import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createTestDb } from "./test-db";

// Inbound email addresses on the server: the endpoint in each service's
// format (authentication, one card per message, status codes that drive the
// services' retries), the board settings actions and the board trash.

const holder = vi.hoisted(() => ({
  db: null as unknown as PrismaClient,
  user: null as null | { id: string; username: string; role: string },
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

const actions = await import("@/server/inbound-email-actions");
const { handleInboundEmail } = await import("@/server/inbound-http");
const { MESSAGES_PER_ADDRESS } = await import("@/lib/inbound-email");

const DOMAIN = "in.example.com";
const SECRET = "inbound-test-secret-0123456789";
const basic = `Basic ${Buffer.from(`mail:${SECRET}`).toString("base64")}`;

let db: PrismaClient;
let cleanup: () => Promise<void>;
let attachmentsDir: string;
type U = { id: string; username: string; role: string };
let owner: U;
let member: U;
let boardId: string;
let inbox: string;
let done: string;
let client = 0;
let ip: string;

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return fd;
}

async function newAddress(): Promise<string> {
  holder.user = owner;
  expect((await actions.issueInboundAddressAction(form({ boardId, columnId: inbox }))).ok).toBe(true);
  const row = await db.boardInboundAddress.findUniqueOrThrow({ where: { boardId } });
  return `${row.token}@${DOMAIN}`;
}

function message(to: string, opts: { id?: string; subject?: string; body?: string } = {}) {
  return [
    "From: Ada Lovelace <ada@example.com>",
    `To: ${to}`,
    `Subject: ${opts.subject ?? "Printer on fire"}`,
    `Message-ID: ${opts.id ?? "<m1@example.com>"}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    opts.body ?? "It really is.",
  ].join("\r\n");
}

function post(provider: string, body: BodyInit, headers: Record<string, string> = {}, query = "") {
  return handleInboundEmail(
    provider,
    new Request(`http://localhost/api/inbound/email/${provider}${query}`, {
      method: "POST",
      body,
      headers: { authorization: basic, "x-forwarded-for": ip, ...headers },
    })
  );
}

const cards = () =>
  db.taskCard.findMany({ where: { column: { boardId } }, include: { attachments: true }, orderBy: { createdAt: "asc" } });

beforeAll(async () => {
  process.env.AUTH_SECRET = "inbound-test-app-secret";
  attachmentsDir = mkdtempSync(join(tmpdir(), "kanbun-inbound-att-"));
  process.env.ATTACHMENTS_DIR = attachmentsDir;
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  const mk = (username: string) => db.user.create({ data: { username, passwordHash: "x", role: "member" } });
  const [o, m] = await Promise.all([mk("olga"), mk("mike")]);
  owner = { id: o.id, username: o.username, role: o.role };
  member = { id: m.id, username: m.username, role: m.role };
}, 60_000);

afterAll(async () => {
  for (const key of ["ATTACHMENTS_DIR", "INBOUND_EMAIL_DOMAIN", "INBOUND_EMAIL_SECRET", "INBOUND_EMAIL_MAILGUN_SIGNING_KEY"]) {
    delete process.env[key];
  }
  await cleanup();
  rmSync(attachmentsDir, { recursive: true, force: true });
});

beforeEach(async () => {
  process.env.INBOUND_EMAIL_DOMAIN = DOMAIN;
  process.env.INBOUND_EMAIL_SECRET = SECRET;
  delete process.env.INBOUND_EMAIL_MAILGUN_SIGNING_KEY;
  // A new client address per test, so counted failures do not carry over.
  ip = `203.0.113.${++client}`;
  holder.user = owner;
  await db.board.deleteMany();
  await db.trashItem.deleteMany();
  await db.auditLog.deleteMany();
  const board = await db.board.create({
    data: {
      name: "Support",
      members: { create: [{ userId: owner.id, role: "owner" }, { userId: member.id }] },
      columns: { create: [{ name: "Inbox", position: 0 }, { name: "Done", position: 1 }] },
    },
    include: { columns: true },
  });
  boardId = board.id;
  inbox = board.columns.find((c) => c.name === "Inbox")!.id;
  done = board.columns.find((c) => c.name === "Done")!.id;
});

describe("the board's address", () => {
  it("is for owners and admins, and needs an inbound domain", async () => {
    holder.user = member;
    for (const action of [
      actions.issueInboundAddressAction,
      actions.setInboundColumnAction,
      actions.setInboundEnabledAction,
      actions.deleteInboundAddressAction,
    ]) {
      expect(await action(form({ boardId, columnId: inbox }))).toEqual({ ok: false, error: "forbidden" });
    }
    holder.user = owner;
    delete process.env.INBOUND_EMAIL_DOMAIN;
    expect(await actions.issueInboundAddressAction(form({ boardId, columnId: inbox }))).toEqual({ ok: false, error: "invalid" });
    expect(await db.boardInboundAddress.count()).toBe(0);
  });

  it("can be replaced, switched off and deleted, each in the audit log", async () => {
    const first = await newAddress();
    const second = await newAddress();
    expect(second).not.toBe(first);
    expect(await (await post("raw", message(first))).json()).toEqual({ created: 0, duplicate: 0, ignored: 1 });

    await actions.setInboundEnabledAction(form({ boardId, enabled: "false" }));
    expect(await (await post("raw", message(second))).json()).toEqual({ created: 0, duplicate: 0, ignored: 1 });
    await actions.setInboundEnabledAction(form({ boardId, enabled: "true" }));
    await actions.setInboundColumnAction(form({ boardId, columnId: done }));
    expect(await (await post("raw", message(second))).json()).toEqual({ created: 1, duplicate: 0, ignored: 0 });
    expect((await cards())[0].columnId).toBe(done);

    await actions.deleteInboundAddressAction(form({ boardId }));
    expect(await db.boardInboundAddress.count()).toBe(0);
    const log = await db.auditLog.findMany();
    expect(log.map((a) => a.action).sort()).toEqual(
      [
        "inboundEmail.create",
        "inboundEmail.delete",
        "inboundEmail.disable",
        "inboundEmail.enable",
        "inboundEmail.rotate",
        "inboundEmail.update",
      ].sort()
    );
    // The log names the address without giving it away.
    expect(JSON.stringify(log)).not.toContain(second.split("@")[0]);
  });
});

describe("the endpoint", () => {
  it("is not there without a configuration, or for an unknown format", async () => {
    expect((await post("smtp", "x")).status).toBe(404);
    delete process.env.INBOUND_EMAIL_SECRET;
    expect((await post("raw", "x")).status).toBe(404);
  });

  it("asks for credentials, and stops an address that keeps guessing", async () => {
    const to = await newAddress();
    const anonymous = await post("raw", message(to), { authorization: "" });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("www-authenticate")).toContain("Basic");
    for (let i = 0; i < 30; i++) expect((await post("raw", message(to), { authorization: "Bearer wrong" })).status).toBe(401);
    // Even the right secret waits now, and nothing was created.
    expect((await post("raw", message(to))).status).toBe(429);
    expect(await cards()).toHaveLength(0);
  });

  it("makes one card per message with the sender, history and attachments", async () => {
    const to = await newAddress();
    const mime = [
      "From: Ada <ada@example.com>",
      "To: someone@else.test",
      "Subject: Invoice",
      "Message-ID: <inv@example.com>",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="b"',
      "",
      "--b",
      "Content-Type: text/plain",
      "",
      "See attached.",
      "--b",
      'Content-Type: text/plain; name="notes.txt"',
      'Content-Disposition: attachment; filename="notes.txt"',
      "",
      "line",
      "--b--",
      "",
    ].join("\r\n");
    // The address is only on the envelope (Bcc), given as ?recipient=.
    const send = () => post("raw", mime, { "content-type": "message/rfc822" }, `?recipient=${encodeURIComponent(to)}`);
    expect(await (await send()).json()).toEqual({ created: 1, duplicate: 0, ignored: 0 });
    expect(await (await send()).json()).toEqual({ created: 0, duplicate: 1, ignored: 0 });

    const [card, ...rest] = await cards();
    expect(rest).toHaveLength(0);
    expect(card).toMatchObject({ title: "Invoice", columnId: inbox, createdById: null });
    expect(card.description).toContain("**From:** Ada");
    expect(card.description).toContain("See attached.");
    expect(card.attachments.map((a) => a.fileName)).toEqual(["notes.txt"]);
    const history = await db.cardActivity.findMany({ where: { cardId: card.id } });
    expect(history.map((h) => h.type)).toEqual(["createdByEmail"]);
    expect((await db.boardInboundAddress.findUniqueOrThrow({ where: { boardId } })).lastReceivedAt).not.toBeNull();
  });

  it("takes Postmark's JSON, turning an HTML-only message into text", async () => {
    const to = await newAddress();
    const res = await post(
      "postmark",
      JSON.stringify({
        From: "ada@example.com",
        FromFull: { Email: "ada@example.com", Name: "Ada" },
        ToFull: [{ Email: to }],
        MessageID: "pm-1",
        Subject: "Zażółć",
        TextBody: "",
        HtmlBody: "<p>Gęślą <b>jaźń</b></p><script>alert(1)</script>",
      }),
      { "content-type": "application/json" }
    );
    expect(await res.json()).toEqual({ created: 1, duplicate: 0, ignored: 0 });
    const [card] = await cards();
    expect(card.title).toBe("Zażółć");
    expect(card.description).toContain("Gęślą jaźń");
    expect(card.description).not.toMatch(/<\/?(p|b|script)>/);
    expect(card.description).not.toContain("alert");
    // 403 stops Postmark's retries.
    expect((await post("postmark", "{")).status).toBe(403);
    expect((await post("postmark", "{}")).status).toBe(403);
  });

  it("takes Mailgun's MIME form with credentials or with its signature", async () => {
    const to = await newAddress();
    const body = (extra: Record<string, string> = {}) =>
      new URLSearchParams({ recipient: to, "body-mime": message("x@else.test", { id: extra.id }), ...extra }).toString();
    const urlencoded = { "content-type": "application/x-www-form-urlencoded" };
    expect(await (await post("mailgun-mime", body({ id: "<a@x>" }), urlencoded)).json()).toMatchObject({ created: 1 });

    process.env.INBOUND_EMAIL_MAILGUN_SIGNING_KEY = "mg-key";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const token = "f".repeat(50);
    const signature = createHmac("sha256", "mg-key").update(timestamp + token).digest("hex");
    const anonymous = { ...urlencoded, authorization: "" };
    const signed = body({ id: "<b@x>", timestamp, token, signature });
    expect(await (await post("mailgun-mime", signed, anonymous)).json()).toMatchObject({ created: 1 });
    expect((await post("mailgun-mime", body({ id: "<c@x>" }), anonymous)).status).toBe(401);
    // The signature is Mailgun's only.
    expect((await post("raw", message(to), { authorization: "" })).status).toBe(401);
    // 406 stops Mailgun's retries.
    expect((await post("mailgun-mime", "recipient=x", urlencoded)).status).toBe(406);
    expect(await cards()).toHaveLength(2);
  });

  it("takes SES notifications through SNS and confirms the subscription at Amazon", async () => {
    const to = await newAddress();
    const notification = {
      notificationType: "Received",
      receipt: { recipients: [to], virusVerdict: { status: "PASS" } },
      content: Buffer.from(message("x@else.test")).toString("base64"),
    };
    const sns = { "content-type": "text/plain; charset=UTF-8" };
    const res = await post("ses", JSON.stringify({ Type: "Notification", Message: JSON.stringify(notification) }), sns);
    expect(await res.json()).toMatchObject({ created: 1 });
    expect((await cards())[0].title).toBe("Printer on fire");

    const fetched = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));
    try {
      const url = "https://sns.eu-central-1.amazonaws.com/?Action=ConfirmSubscription";
      const confirm = (SubscribeURL: string) => post("ses", JSON.stringify({ Type: "SubscriptionConfirmation", SubscribeURL }), sns);
      expect((await confirm("https://evil.test/")).status).toBe(422);
      expect(fetched).not.toHaveBeenCalled();
      expect((await confirm(url)).status).toBe(200);
      expect(fetched).toHaveBeenCalledWith(url, expect.objectContaining({ redirect: "error" }));
    } finally {
      fetched.mockRestore();
    }
  });

  it("uses the first column when the chosen one was deleted, and keeps mail waiting with none", async () => {
    const to = await newAddress();
    await actions.setInboundColumnAction(form({ boardId, columnId: done }));
    await db.boardColumn.delete({ where: { id: done } });
    expect(await (await post("raw", message(to))).json()).toMatchObject({ created: 1 });
    expect((await cards())[0].columnId).toBe(inbox);

    await db.boardColumn.deleteMany({ where: { boardId } });
    // 503: the service delivers it again later.
    expect((await post("raw", message(to, { id: "<later@x>" }))).status).toBe(503);
  });

  it("limits how fast one address makes cards", async () => {
    const to = await newAddress();
    for (let i = 0; i < MESSAGES_PER_ADDRESS; i++) {
      expect((await post("raw", message(to, { id: `<n${i}@x>` }))).status).toBe(200);
    }
    expect((await post("raw", message(to, { id: "<over@x>" }))).status).toBe(429);
    // A message already taken is still answered as such.
    expect(await (await post("raw", message(to, { id: "<n0@x>" }))).json()).toMatchObject({ duplicate: 1 });
    expect(await cards()).toHaveLength(MESSAGES_PER_ADDRESS);
  }, 60_000);

  it("refuses a message over the size limit", async () => {
    const res = await post("raw", "x", { "content-length": String(200 * 1024 * 1024) });
    expect(res.status).toBe(422);
  });
});

describe("board trash", () => {
  it("keeps the address, which works again after a restore", async () => {
    const to = await newAddress();
    const { trashBoard, restoreTrashItem } = await import("@/server/trash");
    const trashId = await trashBoard(boardId, owner.id);
    expect(await (await post("raw", message(to))).json()).toMatchObject({ ignored: 1 });
    await restoreTrashItem(await db.trashItem.findUniqueOrThrow({ where: { id: trashId } }));
    expect(await (await post("raw", message(to))).json()).toMatchObject({ created: 1 });
  });
});
