import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createTestDb } from "./test-db";

// Email to card on the server: the board settings actions (who may manage
// the mailbox, the password never stored or returned in the clear, the audit
// log) and the poller (one card per message, dedupe by Message-ID,
// attachments, failures counted and the mailbox switched off). The IMAP
// server is a fake session: no network.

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

const actions = await import("@/server/email-to-card-actions");
const mail = await import("@/server/email-to-card");
const { EMAIL_FAILURE_LIMIT, POLL_INTERVAL_MS } = await import("@/lib/email-to-card");
type MailSession = import("@/server/email-to-card").MailSession;
type MailboxConnection = import("@/server/email-to-card").MailboxConnection;

let db: PrismaClient;
let cleanup: () => Promise<void>;
let attachmentsDir: string;

type U = { id: string; username: string; role: string };
let owner: U;
let member: U;
let observer: U;
let guest: U;
let admin: U;
let boardId: string;
let inbox: string;

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return fd;
}

const settings = () => ({
  boardId,
  host: "imap.example.com",
  port: "993",
  security: "tls",
  username: "board@example.com",
  password: "s3cret-pass",
  folder: "",
  columnId: inbox,
});

// ---------------------------------------------------------------------------
// A fake IMAP server
// ---------------------------------------------------------------------------

interface FakeMessage {
  uid: number;
  raw: string;
  seen?: boolean;
  /** Reported size; defaults to the raw length. */
  size?: number;
}

class FakeServer {
  messages: FakeMessage[] = [];
  connections: MailboxConnection[] = [];
  fail: unknown = null;
  /** markSeen throws for these uids (an interrupted poll). */
  seenFails = new Set<number>();
  add(raw: string, extra: Partial<FakeMessage> = {}) {
    this.messages.push({ uid: this.messages.length + 1, raw, ...extra });
  }
  connect = async (c: MailboxConnection): Promise<MailSession> => {
    this.connections.push(c);
    if (this.fail) throw this.fail;
    return {
      unseen: async (limit) =>
        this.messages
          .filter((m) => !m.seen)
          .slice(0, limit)
          .map((m) => ({ uid: m.uid, size: m.size ?? m.raw.length, messageId: /^Message-ID: (.*)$/im.exec(m.raw)?.[1].trim() ?? null })),
      countUnseen: async () => this.messages.filter((m) => !m.seen).length,
      source: async (uid) => Buffer.from(this.messages.find((m) => m.uid === uid)!.raw),
      markSeen: async (uid) => {
        if (this.seenFails.has(uid)) throw new Error("connection lost");
        this.messages.find((m) => m.uid === uid)!.seen = true;
      },
      close: async () => {},
    };
  };
}

let server: FakeServer;

function message(opts: { id?: string | null; subject?: string; from?: string; body?: string; html?: string; attachment?: { name: string; type: string; data: Buffer } }) {
  const headers = [
    `From: ${opts.from ?? "Ada Lovelace <ada@example.com>"}`,
    "To: board@example.com",
    opts.subject !== undefined ? `Subject: ${opts.subject}` : null,
    opts.id === null ? null : `Message-ID: ${opts.id ?? "<m1@example.com>"}`,
    "MIME-Version: 1.0",
  ].filter(Boolean);
  if (opts.attachment) {
    const a = opts.attachment;
    return [
      ...headers,
      'Content-Type: multipart/mixed; boundary="b1"',
      "",
      "--b1",
      "Content-Type: text/plain; charset=utf-8",
      "",
      opts.body ?? "See attached.",
      "--b1",
      `Content-Type: ${a.type}; name="${a.name}"`,
      `Content-Disposition: attachment; filename="${a.name}"`,
      "Content-Transfer-Encoding: base64",
      "",
      a.data.toString("base64"),
      "--b1--",
      "",
    ].join("\r\n");
  }
  if (opts.html) return [...headers, "Content-Type: text/html; charset=utf-8", "", opts.html].join("\r\n");
  return [...headers, "Content-Type: text/plain; charset=utf-8", "", opts.body ?? "Hello board"].join("\r\n");
}

async function addMailbox(extra: Partial<{ enabled: boolean; columnId: string | null; failureCount: number; passwordEnc: string }> = {}) {
  return db.boardMailbox.create({
    data: {
      boardId,
      host: "imap.example.com",
      port: 993,
      security: "tls",
      username: "board@example.com",
      passwordEnc: extra.passwordEnc ?? mail.encryptMailboxPassword("s3cret-pass"),
      columnId: extra.columnId === undefined ? inbox : extra.columnId,
      enabled: extra.enabled ?? true,
      failureCount: extra.failureCount ?? 0,
    },
  });
}

const poll = (id: string, now = new Date()) => mail.pollMailbox(id, { db, connect: server.connect, now });
const cards = () => db.taskCard.findMany({ where: { column: { boardId } }, orderBy: { position: "asc" } });
const auditActions = async () => (await db.auditLog.findMany({ orderBy: { createdAt: "asc" } })).map((a) => a.action);

beforeAll(async () => {
  process.env.AUTH_SECRET = "email-test-secret";
  attachmentsDir = mkdtempSync(join(tmpdir(), "kanbun-mail-att-"));
  process.env.ATTACHMENTS_DIR = attachmentsDir;
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  const mk = (username: string, role: string) => db.user.create({ data: { username, passwordHash: "x", role } });
  const [o, m, ob, g, a] = await Promise.all([mk("olga", "member"), mk("mike", "member"), mk("otto", "member"), mk("gina", "guest"), mk("root", "admin")]);
  const u = (x: { id: string; username: string; role: string }) => ({ id: x.id, username: x.username, role: x.role });
  [owner, member, observer, guest, admin] = [u(o), u(m), u(ob), u(g), u(a)];
}, 60_000);

afterAll(async () => {
  delete process.env.ATTACHMENTS_DIR;
  delete process.env.WEBHOOK_ALLOW_PRIVATE;
  await cleanup();
  rmSync(attachmentsDir, { recursive: true, force: true });
});

beforeEach(async () => {
  server = new FakeServer();
  holder.user = owner;
  delete process.env.WEBHOOK_ALLOW_PRIVATE;
  await db.board.deleteMany();
  await db.trashItem.deleteMany();
  await db.auditLog.deleteMany();
  const board = await db.board.create({
    data: {
      name: "Support",
      members: {
        create: [
          { userId: owner.id, role: "owner" },
          { userId: member.id },
          { userId: observer.id, role: "observer" },
          { userId: guest.id, role: "owner" },
        ],
      },
      columns: { create: [{ name: "Inbox", position: 0 }, { name: "Done", position: 1 }] },
    },
    include: { columns: true },
  });
  boardId = board.id;
  inbox = board.columns.find((c) => c.name === "Inbox")!.id;
});

describe("managing the mailbox", () => {
  it("is for board owners and admins only, never members, observers or guests", async () => {
    for (const u of [member, observer, guest]) {
      holder.user = u;
      expect(await actions.saveMailboxAction(form(settings()))).toEqual({ ok: false, error: "forbidden" });
    }
    holder.user = null;
    expect(await actions.saveMailboxAction(form(settings()))).toEqual({ ok: false, error: "unauthorized" });
    expect(await db.boardMailbox.count()).toBe(0);

    holder.user = admin;
    expect((await actions.saveMailboxAction(form(settings()))).ok).toBe(true);

    // Once it exists, the others still can not test, switch or delete it.
    for (const u of [member, observer, guest]) {
      holder.user = u;
      expect(await actions.testMailboxAction(form({ boardId }))).toEqual({ ok: false, error: "forbidden" });
      expect(await actions.setMailboxEnabledAction(form({ boardId, enabled: "true" }))).toEqual({ ok: false, error: "forbidden" });
      expect(await actions.deleteMailboxAction(form({ boardId }))).toEqual({ ok: false, error: "forbidden" });
    }
    expect(await db.boardMailbox.findUniqueOrThrow({ where: { boardId } })).toMatchObject({ enabled: false });
  });

  it("stores the password encrypted, starts switched off and keeps the password when left empty", async () => {
    const saved = await actions.saveMailboxAction(form(settings()));
    expect(saved).toEqual({ ok: true, data: undefined });
    const row = await db.boardMailbox.findUniqueOrThrow({ where: { boardId } });
    expect(row.enabled).toBe(false);
    expect(row.folder).toBe("INBOX");
    expect(row.passwordEnc).not.toContain("s3cret-pass");
    expect(mail.decryptMailboxPassword(row.passwordEnc)).toBe("s3cret-pass");

    // Edit without a password: the stored one stays.
    expect((await actions.saveMailboxAction(form({ ...settings(), password: "", folder: "Support" }))).ok).toBe(true);
    const edited = await db.boardMailbox.findUniqueOrThrow({ where: { boardId } });
    expect(edited.passwordEnc).toBe(row.passwordEnc);
    expect(edited.folder).toBe("Support");

    const logs = await db.auditLog.findMany({ orderBy: { createdAt: "asc" } });
    expect(logs.map((l) => l.action)).toEqual(["emailToCard.create", "emailToCard.update"]);
    for (const l of logs) expect(l.details).not.toContain("s3cret-pass");
    expect(JSON.parse(logs[1].details)).toMatchObject({ passwordChanged: false, folder: "Support", column: "Inbox" });
  });

  it("needs a password the first time and a column of this board", async () => {
    expect(await actions.saveMailboxAction(form({ ...settings(), password: "" }))).toEqual({ ok: false, error: "invalid" });
    const other = await db.board.create({ data: { name: "Other", columns: { create: [{ name: "X", position: 0 }] } }, include: { columns: true } });
    expect(await actions.saveMailboxAction(form({ ...settings(), columnId: other.columns[0].id }))).toEqual({ ok: false, error: "invalid" });
  });

  it("refuses private hosts unless WEBHOOK_ALLOW_PRIVATE=1", async () => {
    for (const host of ["127.0.0.1", "localhost", "10.1.2.3", "imap://x"]) {
      expect(await actions.saveMailboxAction(form({ ...settings(), host }))).toEqual({ ok: false, error: "mailboxHost" });
    }
    process.env.WEBHOOK_ALLOW_PRIVATE = "1";
    expect((await actions.saveMailboxAction(form({ ...settings(), host: "127.0.0.1" }))).ok).toBe(true);
  });

  it("audits turning on and off, testing and deleting", async () => {
    await actions.saveMailboxAction(form(settings()));
    expect((await actions.setMailboxEnabledAction(form({ boardId, enabled: "true" }))).ok).toBe(true);
    expect((await db.boardMailbox.findUniqueOrThrow({ where: { boardId } })).enabled).toBe(true);
    expect((await actions.setMailboxEnabledAction(form({ boardId, enabled: "false" }))).ok).toBe(true);
    // The action uses the real connector; a private address is refused by
    // the SSRF guard before any DNS lookup or connection.
    await db.boardMailbox.update({ where: { boardId }, data: { host: "127.0.0.1" } });
    const tested = await actions.testMailboxAction(form({ boardId }));
    expect(tested).toEqual({ ok: true, data: { ok: false, error: "The host is a private or reserved address." } });
    expect((await actions.deleteMailboxAction(form({ boardId }))).ok).toBe(true);
    expect(await db.boardMailbox.count()).toBe(0);
    expect(await auditActions()).toEqual([
      "emailToCard.create",
      "emailToCard.enable",
      "emailToCard.disable",
      "emailToCard.test",
      "emailToCard.delete",
    ]);
  });
});

describe("the SSRF guard", () => {
  it("refuses private addresses before connecting", async () => {
    await expect(mail.resolveMailHost("127.0.0.1", false)).rejects.toThrow(/private or reserved/);
    await expect(mail.resolveMailHost("localhost", false)).rejects.toThrow(/private or reserved/);
    await expect(mail.resolveMailHost("127.0.0.1", true)).resolves.toBe("127.0.0.1");
  });
});

describe("polling", () => {
  it("turns each unseen message into one card and marks it as read", async () => {
    const m = await addMailbox();
    server.add(message({ id: "<a@example.com>", subject: "Printer jammed", body: "Floor 2, again." }));
    server.add(message({ id: "<b@example.com>", subject: undefined, body: "No subject here" }));
    server.add(message({ id: "<c@example.com>", subject: "Old", body: "x" }), { seen: true });

    const result = await poll(m.id);
    expect(result).toEqual({ ok: true, created: 2, skipped: 0, error: null });
    const list = await cards();
    expect(list.map((c) => c.title)).toEqual(["Printer jammed", "(no subject)"]);
    expect(list[0].description).toBe("**From:** Ada Lovelace \\<ada@example.com\\>\n\nFloor 2, again.");
    expect(list[0].createdById).toBeNull();
    expect(server.messages.every((x) => x.seen)).toBe(true);
    expect(server.connections[0]).toMatchObject({ host: "imap.example.com", port: 993, security: "tls", password: "s3cret-pass", folder: "INBOX" });

    const history = await db.cardActivity.findMany({ where: { cardId: list[0].id } });
    expect(history.map((h) => [h.type, h.actorId, JSON.parse(h.data)])).toEqual([
      ["createdByEmail", null, { column: "Inbox", columnId: inbox, from: "Ada Lovelace <ada@example.com>" }],
    ]);
    const saved = await db.boardMailbox.findUniqueOrThrow({ where: { id: m.id } });
    expect(saved).toMatchObject({ failureCount: 0, lastError: null });
    expect(saved.lastSuccessAt).not.toBeNull();
  });

  it("never makes two cards from one message, even when marking it as read failed", async () => {
    const m = await addMailbox();
    server.add(message({ id: "<dup@example.com>", subject: "Once" }));
    server.seenFails.add(1);
    const first = await poll(m.id);
    expect(first?.ok).toBe(false); // the connection broke after the card was made
    expect(await cards()).toHaveLength(1);

    server.seenFails.clear();
    // The same message delivered a second time (another copy, same Message-ID).
    server.add(message({ id: "<dup@EXAMPLE.com>", subject: "Once" }));
    const second = await poll(m.id, new Date(Date.now() + 10 * POLL_INTERVAL_MS));
    expect(second).toMatchObject({ ok: true, created: 0 });
    expect(await cards()).toHaveLength(1);
    expect(server.messages.every((x) => x.seen)).toBe(true);
    expect(await db.boardMailboxMessage.count({ where: { mailboxId: m.id } })).toBe(1);
  });

  it("dedupes messages without a Message-ID by their content", async () => {
    const m = await addMailbox();
    const raw = message({ id: null, subject: "No id" });
    server.add(raw);
    server.add(raw);
    expect(await poll(m.id)).toMatchObject({ ok: true, created: 1 });
    expect(await cards()).toHaveLength(1);
  });

  it("converts HTML-only mail to text, so no markup reaches the card", async () => {
    const m = await addMailbox();
    server.add(message({ subject: "Html", html: '<p>Hello <b>team</b></p><script>alert(1)</script><img src="x" onerror="alert(1)">' }));
    await poll(m.id);
    const [card] = await cards();
    expect(card.description).toContain("Hello team");
    expect(card.description).not.toMatch(/<script|<img|<p>|alert/);
  });

  it("keeps attachments within the size limit and lists the rest", async () => {
    const m = await addMailbox();
    const png = Buffer.from(
      "89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082",
      "hex"
    );
    server.add(message({ id: "<att@example.com>", subject: "Screenshot", attachment: { name: "shot.png", type: "image/png", data: png } }));
    vi.stubEnv("ATTACHMENT_MAX_MB", "10");
    await poll(m.id);
    const [card] = await cards();
    const files = await db.cardAttachment.findMany({ where: { cardId: card.id } });
    expect(files.map((f) => [f.fileName, f.mimeType, f.uploaderId])).toEqual([["shot.png", "image/png", null]]);

    // Over the limit: not stored, named in the description.
    vi.stubEnv("ATTACHMENT_MAX_MB", "0.00001");
    server.add(message({ id: "<big@example.com>", subject: "Big", attachment: { name: "big.png", type: "image/png", data: png } }));
    await poll(m.id, new Date(Date.now() + 10 * POLL_INTERVAL_MS));
    vi.unstubAllEnvs();
    const big = (await cards()).find((c) => c.title === "Big")!;
    expect(await db.cardAttachment.count({ where: { cardId: big.id } })).toBe(0);
    expect(big.description).toContain("**Attachments not kept:** big.png \\(too large\\)");
  });

  it("skips oversized messages: audited and shown, marked as read, not counted as a failed poll", async () => {
    const m = await addMailbox();
    server.add(message({ id: "<huge@example.com>", subject: "Huge" }), { size: 500 * 1024 * 1024 });
    const result = await poll(m.id);
    expect(result).toMatchObject({ ok: true, created: 0, skipped: 1 });
    expect(result?.error).toMatch(/larger than/);
    expect(await cards()).toHaveLength(0);
    expect(server.messages[0].seen).toBe(true);
    const saved = await db.boardMailbox.findUniqueOrThrow({ where: { id: m.id } });
    expect(saved.failureCount).toBe(0);
    expect(saved.lastError).toMatch(/larger than/);
    const log = await db.auditLog.findFirstOrThrow({ where: { action: "emailToCard.failure" } });
    expect(JSON.parse(log.details)).toMatchObject({ kind: "oversize", boardId });
  });

  it("counts failed polls, audits each and switches the mailbox off after the limit", async () => {
    const m = await addMailbox({ failureCount: EMAIL_FAILURE_LIMIT - 2 });
    server.fail = Object.assign(new Error("Authentication failed for s3cret-pass"), { authenticationFailed: true });
    const first = await poll(m.id);
    expect(first).toMatchObject({ ok: false, created: 0 });
    expect(first?.error).toMatch(/^Sign-in failed/);
    let saved = await db.boardMailbox.findUniqueOrThrow({ where: { id: m.id } });
    expect(saved).toMatchObject({ enabled: true, failureCount: EMAIL_FAILURE_LIMIT - 1 });
    expect(saved.lastError).not.toContain("s3cret-pass");

    await poll(m.id, new Date(Date.now() + 1000 * POLL_INTERVAL_MS));
    saved = await db.boardMailbox.findUniqueOrThrow({ where: { id: m.id } });
    expect(saved).toMatchObject({ enabled: false, failureCount: EMAIL_FAILURE_LIMIT });
    expect(await auditActions()).toEqual(["emailToCard.failure", "emailToCard.failure", "emailToCard.disable"]);
    const logs = await db.auditLog.findMany();
    for (const l of logs) expect(l.details).not.toContain("s3cret-pass");
    expect(JSON.parse(logs.find((l) => l.action === "emailToCard.failure")!.details)).toMatchObject({ kind: "auth" });

    // Switched off: no more connections.
    const before = server.connections.length;
    expect(await poll(m.id, new Date(Date.now() + 2000 * POLL_INTERVAL_MS))).toBeNull();
    expect(server.connections.length).toBe(before);
  });

  it("resets the failure count after a successful poll", async () => {
    const m = await addMailbox({ failureCount: 3 });
    expect((await poll(m.id))?.ok).toBe(true);
    expect((await db.boardMailbox.findUniqueOrThrow({ where: { id: m.id } })).failureCount).toBe(0);
  });

  it("switches off when the target column is gone, without connecting", async () => {
    const m = await addMailbox({ columnId: null });
    const result = await poll(m.id);
    expect(result?.ok).toBe(false);
    expect(server.connections).toHaveLength(0);
    expect((await db.boardMailbox.findUniqueOrThrow({ where: { id: m.id } })).enabled).toBe(false);
    expect(await auditActions()).toEqual(["emailToCard.failure", "emailToCard.disable"]);
  });

  it("reports a password that can not be decrypted (AUTH_SECRET changed)", async () => {
    const m = await addMailbox({ passwordEnc: "v1:garbage" });
    const result = await poll(m.id);
    expect(result?.error).toMatch(/AUTH_SECRET/);
    expect(server.connections).toHaveLength(0);
    expect((await db.boardMailbox.findUniqueOrThrow({ where: { id: m.id } })).failureCount).toBe(1);
  });

  it("the job polls due mailboxes only, and never disabled ones", async () => {
    const now = new Date();
    const m = await addMailbox();
    server.add(message({ id: "<j1@example.com>", subject: "Job" }));
    await mail.runEmailToCard({ db, connect: server.connect, now });
    expect(await cards()).toHaveLength(1);
    // Checked a moment ago: not due yet.
    server.add(message({ id: "<j2@example.com>", subject: "Later" }));
    await mail.runEmailToCard({ db, connect: server.connect, now: new Date(now.getTime() + 1000) });
    expect(await cards()).toHaveLength(1);
    await mail.runEmailToCard({ db, connect: server.connect, now: new Date(now.getTime() + POLL_INTERVAL_MS + 1000) });
    expect(await cards()).toHaveLength(2);

    await db.boardMailbox.update({ where: { id: m.id }, data: { enabled: false } });
    server.add(message({ id: "<j3@example.com>", subject: "Off" }));
    await mail.runEmailToCard({ db, connect: server.connect, now: new Date(now.getTime() + 10 * POLL_INTERVAL_MS) });
    expect(await cards()).toHaveLength(2);
  });

  it("two overlapping polls of one mailbox: only one runs", async () => {
    const m = await addMailbox();
    server.add(message({ id: "<o@example.com>", subject: "Overlap" }));
    const now = new Date();
    const [a, b] = await Promise.all([poll(m.id, now), poll(m.id, now)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(await cards()).toHaveLength(1);
  });
});

describe("board trash", () => {
  it("keeps the mailbox with its encrypted password, restored switched off", async () => {
    const { trashBoard, restoreTrashItem } = await import("@/server/trash");
    const m = await addMailbox({ enabled: true });
    const trashId = await trashBoard(boardId, owner.id);
    expect(await db.boardMailbox.count()).toBe(0);
    const item = await db.trashItem.findUniqueOrThrow({ where: { id: trashId } });
    expect(item.payload).not.toContain("s3cret-pass");
    await restoreTrashItem(item);
    const restored = await db.boardMailbox.findUniqueOrThrow({ where: { id: m.id } });
    expect(restored).toMatchObject({ boardId, columnId: inbox, enabled: false, passwordEnc: m.passwordEnc });
    expect(mail.decryptMailboxPassword(restored.passwordEnc)).toBe("s3cret-pass");
  });
});

describe("encryption", () => {
  it("round-trips the password with its own key, and not with another purpose's", async () => {
    const { decryptFor } = await import("@/lib/secret-box");
    const enc = mail.encryptMailboxPassword("pässwörd");
    expect(enc).not.toContain("pässwörd");
    expect(mail.decryptMailboxPassword(enc)).toBe("pässwörd");
    expect(mail.encryptMailboxPassword("pässwörd")).not.toBe(enc);
    expect(decryptFor("chat-webhook-url-v1", enc)).toBeNull();
  });
});
