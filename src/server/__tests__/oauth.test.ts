import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import { createTestDb } from "./test-db";

// OAuth sign-in for the MCP endpoint (docs/MCP.md): metadata, registration,
// Client ID Metadata Documents, consent, codes with PKCE, refresh rotation,
// reuse detection, scopes on the MCP endpoint and disconnecting. Real SQLite.

const holder = vi.hoisted(() => ({
  db: null as unknown as PrismaClient,
  user: null as null | { id: string; username: string },
  fetched: [] as string[],
  document: null as unknown,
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
vi.mock("@/auth", () => ({ auth: async () => null, requireUser: async () => holder.user }));
vi.mock("@/lib/get-locale", () => ({ getLocale: async () => "en" }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error("redirect"), { url });
  },
  notFound: () => {
    throw new Error("notFound");
  },
}));
vi.mock("@/server/outbound-http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/outbound-http")>()),
  requestJson: async (url: string) => {
    holder.fetched.push(url);
    return holder.document === null
      ? { status: null, json: null, error: "refused", code: "network" }
      : { status: 200, json: holder.document, error: null, code: null };
  },
}));

const mcp = await import("@/app/api/mcp/route");
const tokenRoute = await import("@/app/api/oauth/token/route");
const registerRoute = await import("@/app/api/oauth/register/route");
const revokeRoute = await import("@/app/api/oauth/revoke/route");
const prm = await import("@/app/.well-known/oauth-protected-resource/api/mcp/route");
const asm = await import("@/app/.well-known/oauth-authorization-server/route");
const actions = await import("@/server/oauth-actions");
const { checkAuthorizeRequest } = await import("@/server/oauth-authorize");

const BASE = "https://kanbun.test";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

let db: PrismaClient;
let cleanup: () => Promise<void>;
let userId: string;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function register(body: Record<string, unknown> = {}) {
  const res = await registerRoute.POST(
    new NextRequest(`${BASE}/api/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none", ...body }),
    })
  );
  const text = await res.text();
  return { status: res.status, body: (res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text) as Loose };
}

/** Sends the consent form; returns the URL it redirects to. */
async function consent(fields: Record<string, string>): Promise<URL> {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  try {
    await actions.answerAuthorizationAction(fd);
  } catch (err) {
    const url = (err as { url?: string }).url;
    if (url) return new URL(url);
    throw err;
  }
  throw new Error("no redirect");
}

async function authorize(clientId: string, opts: { access?: string; scope?: string; decision?: string } = {}) {
  const { verifier, challenge } = pkce();
  const url = await consent({
    client_id: clientId,
    redirect_uri: CALLBACK,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st-1",
    scope: opts.scope ?? "read write",
    resource: `${BASE}/api/mcp`,
    decision: opts.decision ?? "allow",
    access: opts.access ?? "write",
  });
  return { url, verifier, code: url.searchParams.get("code") };
}

async function token(params: Record<string, string>) {
  const res = await tokenRoute.POST(
    new NextRequest(`${BASE}/api/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
    })
  );
  return { status: res.status, headers: res.headers, body: (await res.json()) as Loose };
}

async function exchange(clientId: string, code: string, verifier: string) {
  return token({ grant_type: "authorization_code", code, client_id: clientId, redirect_uri: CALLBACK, code_verifier: verifier, resource: `${BASE}/api/mcp` });
}

async function mcpCall(accessToken: string | null, method: string, params: Record<string, unknown> = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", "mcp-protocol-version": "2025-06-18" };
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  const res = await mcp.POST(
    new NextRequest(`${BASE}/api/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })
  );
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : null) as Loose };
}

beforeAll(async () => {
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  process.env.API_RATE_LIMIT = "100000";
  const user = await db.user.create({ data: { username: "ada", passwordHash: "x", displayName: "Ada" } });
  userId = user.id;
  holder.user = { id: user.id, username: "ada" };
}, 60_000);

afterAll(async () => {
  delete process.env.API_RATE_LIMIT;
  vi.unstubAllEnvs();
  await cleanup();
});

beforeEach(() => {
  vi.stubEnv("MCP_ENABLED", "1");
  vi.stubEnv("NEXTAUTH_URL", BASE);
  holder.document = null;
  holder.fetched = [];
});

describe("OAuth for MCP", () => {
  it("is not there while MCP is off", async () => {
    vi.stubEnv("MCP_ENABLED", "");
    expect(prm.GET().status).toBe(404);
    expect(asm.GET().status).toBe(404);
    expect((await register()).status).toBe(404);
  });

  it("publishes the resource and server metadata", async () => {
    const resource = (await prm.GET().json()) as Loose;
    expect(resource.resource).toBe(`${BASE}/api/mcp`);
    expect(resource.authorization_servers).toEqual([BASE]);
    const server = (await asm.GET().json()) as Loose;
    expect(server.issuer).toBe(BASE);
    expect(server.token_endpoint).toBe(`${BASE}/api/oauth/token`);
    expect(server.code_challenge_methods_supported).toEqual(["S256"]);
  });

  it("answers 401 with the resource metadata when there is no token", async () => {
    const res = await mcpCall(null, "tools/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/api/mcp"`);
    const bad = await mcpCall("kba_" + "0".repeat(64), "tools/list");
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("registers a client and refuses bad redirect URIs", async () => {
    const ok = await register();
    expect(ok.status).toBe(201);
    expect(ok.body.client_id).toMatch(/^kbo_/);
    expect(ok.body.token_endpoint_auth_method).toBe("none");
    const bad = await register({ redirect_uris: ["http://evil.example/cb"] });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("invalid_client_metadata");
  });

  it("runs the whole flow: consent, code, MCP, refresh", async () => {
    const { body: client } = await register();
    const { url, verifier, code } = await authorize(client.client_id);
    expect(url.origin + url.pathname).toBe(CALLBACK);
    expect(url.searchParams.get("state")).toBe("st-1");
    expect(url.searchParams.get("iss")).toBe(BASE);
    expect(code).toMatch(/^kbc_/);

    const wrong = await exchange(client.client_id, code!, "x".repeat(43));
    expect(wrong.body.error).toBe("invalid_grant");

    const again = await authorize(client.client_id);
    const issued = await exchange(client.client_id, again.code!, again.verifier);
    expect(issued.status).toBe(200);
    expect(issued.headers.get("cache-control")).toBe("no-store");
    expect(issued.body).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "read write" });

    const tools = await mcpCall(issued.body.access_token, "tools/list");
    expect(tools.status).toBe(200);
    expect(tools.body.result.tools.map((t: { name: string }) => t.name)).toContain("create_card");
    const board = await mcpCall(issued.body.access_token, "tools/call", { name: "list_boards", arguments: {} });
    expect(board.body.result.isError).toBeFalsy();

    const refreshed = await token({ grant_type: "refresh_token", refresh_token: issued.body.refresh_token, client_id: client.client_id });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.refresh_token).not.toBe(issued.body.refresh_token);
    // The old access token ends with the rotation; the new one works.
    expect((await mcpCall(issued.body.access_token, "ping")).status).toBe(401);
    expect((await mcpCall(refreshed.body.access_token, "ping")).status).toBe(200);

    // Using the old refresh token again ends everything of the grant.
    const reused = await token({ grant_type: "refresh_token", refresh_token: issued.body.refresh_token, client_id: client.client_id });
    expect(reused.body.error).toBe("invalid_grant");
    expect((await mcpCall(refreshed.body.access_token, "ping")).status).toBe(401);
    void verifier;
  });

  it("spends a code once and revokes the tokens of a reused code", async () => {
    const { body: client } = await register();
    const { code, verifier } = await authorize(client.client_id);
    const first = await exchange(client.client_id, code!, verifier);
    expect(first.status).toBe(200);
    const second = await exchange(client.client_id, code!, verifier);
    expect(second.body.error).toBe("invalid_grant");
    expect((await mcpCall(first.body.access_token, "ping")).status).toBe(401);
  });

  it("checks client, redirect URI and resource at the token endpoint", async () => {
    const { body: client } = await register();
    const { body: other } = await register();
    const a = await authorize(client.client_id);
    expect((await exchange(other.client_id, a.code!, a.verifier)).body.error).toBe("invalid_grant");
    const b = await authorize(client.client_id);
    const wrongTarget = await token({
      grant_type: "authorization_code",
      code: b.code!,
      client_id: client.client_id,
      redirect_uri: CALLBACK,
      code_verifier: b.verifier,
      resource: "https://elsewhere.test/api/mcp",
    });
    expect(wrongTarget.body.error).toBe("invalid_target");
    expect((await token({ grant_type: "password", client_id: client.client_id })).body.error).toBe("unsupported_grant_type");
    const secret = await token({ grant_type: "refresh_token", refresh_token: "x", client_id: client.client_id, client_secret: "s" });
    expect(secret.status).toBe(401);
  });

  it("gives read access when the user picks it, and asks for more on a write tool", async () => {
    const { body: client } = await register();
    const { code, verifier } = await authorize(client.client_id, { access: "read" });
    const issued = await exchange(client.client_id, code!, verifier);
    expect(issued.body.scope).toBe("read");
    const write = await mcpCall(issued.body.access_token, "tools/call", { name: "create_card", arguments: {} });
    expect(write.status).toBe(403);
    expect(write.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
  });

  it("never gives more than the app asked for", async () => {
    const { body: client } = await register();
    const { code, verifier } = await authorize(client.client_id, { scope: "read", access: "write" });
    expect((await exchange(client.client_id, code!, verifier)).body.scope).toBe("read");
  });

  it("sends access_denied back when the user says no", async () => {
    const { body: client } = await register();
    const { url, code } = await authorize(client.client_id, { decision: "deny" });
    expect(code).toBeNull();
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("state")).toBe("st-1");
  });

  it("shows bad clients and redirect URIs on its own page, the rest goes back", async () => {
    const { body: client } = await register();
    const base = { client_id: client.client_id, redirect_uri: CALLBACK, response_type: "code", code_challenge: pkce().challenge, code_challenge_method: "S256" };
    expect((await checkAuthorizeRequest({ ...base, client_id: "kbo_nope" })).kind).toBe("page");
    expect((await checkAuthorizeRequest({ ...base, redirect_uri: "https://evil.example/cb" })).kind).toBe("page");
    const plain = await checkAuthorizeRequest({ ...base, code_challenge_method: "plain" });
    expect(plain.kind).toBe("redirect");
    expect(plain.kind === "redirect" && new URL(plain.url).searchParams.get("error")).toBe("invalid_request");
    expect((await checkAuthorizeRequest({ ...base, redirect_uri: undefined })).kind).toBe("ok");
  });

  it("uses a Client ID Metadata Document and caches it", async () => {
    const clientId = "https://assistant.example/oauth/client.json";
    holder.document = { client_id: clientId, client_name: "Assistant", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" };
    const check = await checkAuthorizeRequest({
      client_id: clientId,
      redirect_uri: CALLBACK,
      response_type: "code",
      code_challenge: pkce().challenge,
      code_challenge_method: "S256",
    });
    expect(check.kind === "ok" && check.client.name).toBe("Assistant");
    holder.document = null;
    const { code, verifier } = await authorize(clientId);
    expect((await exchange(clientId, code!, verifier)).status).toBe(200);
    expect(holder.fetched).toEqual([clientId]);

    holder.document = { client_id: "https://other.example/c.json", redirect_uris: [CALLBACK] };
    const wrong = await checkAuthorizeRequest({ client_id: "https://mismatch.example/c.json", redirect_uri: CALLBACK });
    expect(wrong.kind).toBe("page");
  });

  it("lists, disconnects and audits apps; a deactivated user's token stops working", async () => {
    const { body: client } = await register({ client_name: "Listed" });
    const { code, verifier } = await authorize(client.client_id);
    const issued = await exchange(client.client_id, code!, verifier);
    const grant = await db.oAuthGrant.findFirstOrThrow({ where: { userId, client: { clientId: client.client_id } } });

    // Connecting the same app again keeps one grant.
    await authorize(client.client_id);
    expect(await db.oAuthGrant.count({ where: { userId, client: { clientId: client.client_id }, revokedAt: null } })).toBe(1);

    const fd = new FormData();
    fd.set("grantId", grant.id);
    expect((await actions.disconnectAppAction(fd)).ok).toBe(true);
    expect((await mcpCall(issued.body.access_token, "ping")).status).toBe(401);
    const actionsLogged = (await db.auditLog.findMany({ where: { targetId: grant.id } })).map((a) => a.action);
    expect(actionsLogged).toEqual(expect.arrayContaining(["oauth.connect", "oauth.disconnect"]));

    const next = await authorize(client.client_id);
    const fresh = await exchange(client.client_id, next.code!, next.verifier);
    await db.user.update({ where: { id: userId }, data: { deactivatedAt: new Date() } });
    expect((await mcpCall(fresh.body.access_token, "ping")).status).toBe(401);
    await db.user.update({ where: { id: userId }, data: { deactivatedAt: null } });
  });

  it("revokes a token through the revocation endpoint", async () => {
    const { body: client } = await register();
    const { code, verifier } = await authorize(client.client_id);
    const issued = await exchange(client.client_id, code!, verifier);
    const res = await revokeRoute.POST(
      new NextRequest(`${BASE}/api/oauth/revoke`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: issued.body.refresh_token }).toString(),
      })
    );
    expect(res.status).toBe(200);
    expect((await mcpCall(issued.body.access_token, "ping")).status).toBe(401);
  });
});
