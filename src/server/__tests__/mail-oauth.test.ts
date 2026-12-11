import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createTestDb } from "./test-db";

// OAuth2 for IMAP mailboxes: starting and finishing the sign-in, what is
// stored, and polling with access tokens (refresh, rotation, a revoked
// grant). The token endpoint and the IMAP server are fakes: no network.

const holder = vi.hoisted(() => ({
  db: null as unknown as PrismaClient,
  user: null as null | { id: string; username: string; role: string },
  cookies: new Map<string, string>(),
}));
vi.mock("@/lib/db-local", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db-local")>()),
  get prisma() {
    return holder.db;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ set: (name: string, value: string) => holder.cookies.set(name, value) }),
  headers: async () => new Headers(),
}));
vi.mock("@/auth", () => ({
  auth: async () => (holder.user ? { user: holder.user } : null),
  requireUser: async () => holder.user,
}));

const actions = await import("@/server/email-to-card-actions");
const mail = await import("@/server/email-to-card");
const oauth = await import("@/server/mail-oauth");
const { completeMailOauth } = await import("@/server/mail-oauth-connect");
type MailboxConnection = import("@/server/email-to-card").MailboxConnection;

let db: PrismaClient;
let cleanup: () => Promise<void>;

type U = { id: string; username: string; role: string };
let owner: U;
let member: U;
let boardId: string;
let inbox: string;
let done: string;

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return fd;
}

// ---------------------------------------------------------------------------
// The fakes
// ---------------------------------------------------------------------------

/** The token endpoint: records the requests and answers what `reply` says. */
let requests: { url: string; params: Record<string, string> }[] = [];
let reply: { status: number; body: Record<string, unknown> };
const fakeFetch = (async (url: string, init: RequestInit) => {
  requests.push({ url, params: Object.fromEntries(new URLSearchParams(init.body as string)) });
  return new Response(JSON.stringify(reply.body), { status: reply.status });
}) as unknown as typeof fetch;

const tokens = (extra: Record<string, unknown> = {}) => ({
  status: 200,
  body: { access_token: "access-1", expires_in: 3600, scope: "https://mail.google.com/", ...extra },
});

let connections: MailboxConnection[] = [];
let connectError: unknown = null;
const connect = async (c: MailboxConnection) => {
  connections.push(c);
  if (connectError) throw connectError;
  return {
    unseen: async () => [],
    countUnseen: async () => 2,
    source: async () => Buffer.from(""),
    markSeen: async () => {},
    close: async () => {},
  };
};

/** Starts a sign-in as the current user; returns the state and the sealed cookie. */
async function start(extra: Record<string, string> = {}) {
  const result = await actions.startMailboxOauthAction(
    form({ boardId, provider: "google", username: "board@example.com", folder: "", columnId: inbox, ...extra })
  );
  if (!result.ok) throw new Error(result.error);
  const url = new URL(result.data.url);
  return { url, state: url.searchParams.get("state")!, sealed: holder.cookies.get(oauth.MAIL_OAUTH_COOKIE)! };
}

type Started = Awaited<ReturnType<typeof start>>;

const finish = (s: Started, extra: Partial<Parameters<typeof completeMailOauth>[0]> = {}, now?: number) =>
  completeMailOauth(
    { sealed: s.sealed, state: s.state, code: "the-code", error: null, user: holder.user!, ...extra },
    { fetch: fakeFetch, now }
  );

const mailboxRow = () => db.boardMailbox.findUniqueOrThrow({ where: { boardId } });

/** A signed-in Google mailbox, switched on. */
async function signedIn() {
  reply = tokens({ refresh_token: "refresh-1" });
  expect((await finish(await start())).result).toBe("connected");
  requests = [];
  return db.boardMailbox.update({ where: { boardId }, data: { enabled: true } });
}

const poll = (id: string, now = new Date()) => mail.pollMailbox(id, { db, connect, now, fetch: fakeFetch });

beforeAll(async () => {
  process.env.AUTH_SECRET = "oauth-test-secret";
  process.env.NEXTAUTH_URL = "https://kanbun.example.com";
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  const mk = (username: string) => db.user.create({ data: { username, passwordHash: "x", role: "member" } });
  const [o, m] = await Promise.all([mk("olga"), mk("mike")]);
  owner = { id: o.id, username: o.username, role: o.role };
  member = { id: m.id, username: m.username, role: m.role };
}, 60_000);

afterAll(async () => {
  for (const k of ["NEXTAUTH_URL", "IMAP_GOOGLE_CLIENT_ID", "IMAP_GOOGLE_CLIENT_SECRET"]) delete process.env[k];
  await cleanup();
});

beforeEach(async () => {
  process.env.IMAP_GOOGLE_CLIENT_ID = "client-id";
  process.env.IMAP_GOOGLE_CLIENT_SECRET = "client-secret";
  holder.user = owner;
  holder.cookies.clear();
  requests = [];
  connections = [];
  connectError = null;
  reply = tokens();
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

describe("signing in", () => {
  it("sends the browser to the provider with state and PKCE, and saves nothing yet", async () => {
    const s = await start();
    expect(s.url.origin).toBe("https://accounts.google.com");
    expect(Object.fromEntries(s.url.searchParams)).toMatchObject({
      client_id: "client-id",
      redirect_uri: "https://kanbun.example.com/api/mail-oauth/callback",
      response_type: "code",
      scope: "https://mail.google.com/",
      access_type: "offline",
      prompt: "consent",
      login_hint: "board@example.com",
      code_challenge_method: "S256",
    });
    expect(s.url.toString()).not.toContain("client-secret");
    expect(s.sealed).not.toContain("board@example.com");
    expect(await db.boardMailbox.count()).toBe(0);
  });

  it("is for board owners only, and for a provider the instance has set up", async () => {
    holder.user = member;
    const asMember = await actions.startMailboxOauthAction(
      form({ boardId, provider: "google", username: "a@b.com", folder: "", columnId: inbox })
    );
    expect(asMember).toEqual({ ok: false, error: "forbidden" });
    holder.user = owner;
    for (const bad of [{ provider: "microsoft" }, { username: "not an address" }, { columnId: "nope" }]) {
      const result = await actions.startMailboxOauthAction(
        form({ boardId, provider: "google", username: "a@b.com", folder: "", columnId: inbox, ...bad })
      );
      expect(result).toEqual({ ok: false, error: "invalid" });
    }
    expect(holder.cookies.size).toBe(0);
  });

  it("stores the refresh token encrypted, with the provider's server, switched off", async () => {
    reply = tokens({ refresh_token: "refresh-1" });
    const s = await start({ folder: "Support" });
    expect(await finish(s)).toEqual({ boardId, result: "connected" });
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("https://oauth2.googleapis.com/token");
    expect(requests[0].params).toMatchObject({ grant_type: "authorization_code", code: "the-code", client_secret: "client-secret" });
    // The verifier that matches the challenge sent before.
    expect(oauth.pkceChallenge(requests[0].params.code_verifier)).toBe(s.url.searchParams.get("code_challenge"));

    const row = await mailboxRow();
    expect(row).toMatchObject({
      authType: "google",
      host: "imap.gmail.com",
      port: 993,
      security: "tls",
      username: "board@example.com",
      folder: "Support",
      columnId: inbox,
      enabled: false,
      passwordEnc: "",
    });
    expect(row.oauthTokenEnc).not.toContain("refresh-1");
    expect(oauth.decryptMailboxToken(row.oauthTokenEnc!)).toBe("refresh-1");
    const logs = await db.auditLog.findMany();
    expect(logs.map((l) => l.action)).toEqual(["emailToCard.create"]);
    expect(logs[0].details).not.toContain("refresh-1");
    expect(JSON.parse(logs[0].details)).toMatchObject({ signIn: "google", column: "Inbox" });
  });

  it("refuses a callback that is not the sign-in this user started", async () => {
    reply = tokens({ refresh_token: "refresh-1" });
    const s = await start();
    expect(await finish(s, { state: "something-else" })).toEqual({ boardId, result: "expired" });
    expect(await finish(s, {}, Date.now() + oauth.MAIL_OAUTH_STATE_MS + 1000)).toEqual({ boardId, result: "expired" });
    expect(await finish(s, { sealed: undefined })).toEqual({ boardId: null, result: "expired" });
    expect(await finish(s, { sealed: "v1:forged" })).toEqual({ boardId: null, result: "expired" });
    expect(await finish(s, { user: member })).toEqual({ boardId: null, result: "expired" });
    expect(requests).toHaveLength(0);
    expect(await db.boardMailbox.count()).toBe(0);
  });

  it("checks the rights again when the browser comes back", async () => {
    const s = await start();
    await db.boardMember.update({ where: { boardId_userId: { boardId, userId: owner.id } }, data: { role: "member" } });
    expect(await finish(s)).toEqual({ boardId: null, result: "failed" });
    expect(await db.boardMailbox.count()).toBe(0);
  });

  it("says what went wrong, and saves nothing", async () => {
    const s = await start();
    expect((await finish(s, { code: null, error: "access_denied" })).result).toBe("cancelled");
    expect((await finish(s, { code: null, error: "server_error" })).result).toBe("failed");
    reply = tokens({ refresh_token: "r", scope: "openid email" });
    expect((await finish(s)).result).toBe("scope");
    reply = tokens();
    expect((await finish(s)).result).toBe("failed"); // no refresh token
    reply = { status: 401, body: { error: "invalid_client" } };
    expect((await finish(s)).result).toBe("client");
    reply = { status: 400, body: { error: "invalid_grant" } };
    expect((await finish(s)).result).toBe("failed");
    expect(await db.boardMailbox.count()).toBe(0);
  });
});

describe("polling a signed-in mailbox", () => {
  it("gets an access token once and reuses it until it is about to expire", async () => {
    const m = await signedIn();
    const now = new Date();
    expect((await poll(m.id, now))?.ok).toBe(true);
    expect((await poll(m.id, new Date(now.getTime() + 1000)))?.ok).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0].params).toMatchObject({ grant_type: "refresh_token", refresh_token: "refresh-1" });
    expect(connections[0]).toMatchObject({ host: "imap.gmail.com", port: 993, username: "board@example.com", accessToken: "access-1" });
    expect(connections[0].password).toBeUndefined();
  });

  it("sends the token to the provider's server only, whatever the row says", async () => {
    const m = await signedIn();
    await db.boardMailbox.update({ where: { id: m.id }, data: { host: "evil.example.com", port: 143, security: "starttls" } });
    await poll(m.id);
    expect(connections[0]).toMatchObject({ host: "imap.gmail.com", port: 993, security: "tls" });
  });

  it("keeps the refresh token the provider rotates", async () => {
    const m = await signedIn();
    reply = tokens({ refresh_token: "refresh-2" });
    await poll(m.id);
    expect(oauth.decryptMailboxToken((await mailboxRow()).oauthTokenEnc!)).toBe("refresh-2");
  });

  it("switches off at once when the sign-in was revoked", async () => {
    const m = await signedIn();
    reply = { status: 400, body: { error: "invalid_grant", error_description: "Token has been expired or revoked." } };
    const result = await poll(m.id);
    expect(result?.error).toMatch(/Connect the mailbox again/);
    expect(connections).toHaveLength(0);
    expect(await mailboxRow()).toMatchObject({ enabled: false, failureCount: 1 });
    const actionsLogged = (await db.auditLog.findMany({ orderBy: { createdAt: "asc" } })).map((a) => a.action);
    expect(actionsLogged.slice(-2)).toEqual(["emailToCard.failure", "emailToCard.disable"]);
  });

  it("keeps trying when the sign-in server is down or the client secret is refused", async () => {
    const m = await signedIn();
    reply = { status: 503, body: {} };
    expect((await poll(m.id))?.error).toMatch(/HTTP 503/);
    reply = { status: 401, body: { error: "invalid_client" } };
    expect((await poll(m.id, new Date(Date.now() + 60 * 60 * 1000)))?.error).toMatch(/client ID or secret/);
    expect(await mailboxRow()).toMatchObject({ enabled: true, failureCount: 2 });
  });

  it("fails without a connection when the instance no longer has the provider", async () => {
    const m = await signedIn();
    delete process.env.IMAP_GOOGLE_CLIENT_ID;
    expect((await poll(m.id))?.error).toBe("Sign-in with Google is no longer set up on this instance.");
    expect(connections).toHaveLength(0);
    expect(requests).toHaveLength(0);
  });

  it("drops the access token the server refuses and never records it", async () => {
    const m = await signedIn();
    connectError = Object.assign(new Error("AUTHENTICATE failed access-1"), { authenticationFailed: true });
    expect((await poll(m.id))?.error).toMatch(/^Sign-in failed: check that the address/);
    connectError = null;
    await poll(m.id, new Date(Date.now() + 60 * 60 * 1000));
    expect(requests).toHaveLength(2);
    connectError = new Error("socket closed near access-1");
    expect((await poll(m.id, new Date(Date.now() + 2 * 60 * 60 * 1000)))?.error).toBe("socket closed near ***");
  });

  it("tests the connection with a token", async () => {
    const m = await signedIn();
    expect(await mail.testMailbox(m.id, { db, connect, fetch: fakeFetch })).toEqual({ ok: true, unseen: 2 });
  });
});

describe("changing a signed-in mailbox", () => {
  it("changes folder and column without signing in again", async () => {
    const before = await signedIn();
    expect((await actions.saveOauthMailboxAction(form({ boardId, folder: "Done mail", columnId: done }))).ok).toBe(true);
    expect(await mailboxRow()).toMatchObject({ folder: "Done mail", columnId: done, oauthTokenEnc: before.oauthTokenEnc, enabled: true });
    holder.user = member;
    expect(await actions.saveOauthMailboxAction(form({ boardId, folder: "x", columnId: inbox }))).toEqual({ ok: false, error: "forbidden" });
  });

  it("needs a password to turn into a password mailbox, and drops the token then", async () => {
    await signedIn();
    const settings = { boardId, host: "imap.example.com", port: "993", security: "tls", username: "b@example.com", folder: "", columnId: inbox };
    expect(await actions.saveMailboxAction(form({ ...settings, password: "" }))).toEqual({ ok: false, error: "invalid" });
    expect((await actions.saveMailboxAction(form({ ...settings, password: "pw" }))).ok).toBe(true);
    expect(await mailboxRow()).toMatchObject({ authType: "password", oauthTokenEnc: null, host: "imap.example.com" });
  });

  it("keeps the sign-in through the board trash", async () => {
    const { trashBoard, restoreTrashItem } = await import("@/server/trash");
    const m = await signedIn();
    const trashId = await trashBoard(boardId, owner.id);
    const item = await db.trashItem.findUniqueOrThrow({ where: { id: trashId } });
    expect(item.payload).not.toContain("refresh-1");
    await restoreTrashItem(item);
    expect(await mailboxRow()).toMatchObject({ authType: "google", oauthTokenEnc: m.oauthTokenEnc, enabled: false });
  });
});
