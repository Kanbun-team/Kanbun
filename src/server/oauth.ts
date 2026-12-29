// OAuth sign-in for the MCP endpoint (docs/MCP.md): clients, consent (grants),
// codes and tokens in the database. The HTTP side is in ./oauth-http.ts, the
// consent screen in src/app/oauth/authorize, the pure helpers in
// src/lib/oauth.ts.

import { prisma } from "@/lib/db-local";
import { hashToken } from "@/lib/api-tokens";
import { MCP_PATH } from "@/lib/mcp";
import {
  ACCESS_PREFIX,
  ACCESS_TTL_MS,
  CODE_PREFIX,
  CODE_TTL_MS,
  METADATA_STALE_MS,
  METADATA_TTL_MS,
  REFRESH_PREFIX,
  REFRESH_TTL_MS,
  generateClientId,
  generateSecret,
  isMetadataClientId,
  pkceMatches,
  readClientMetadata,
  type OAuthScope,
} from "@/lib/oauth";
import { appBaseUrl } from "@/server/email";
import { requestJson } from "@/server/outbound-http";
import type { ApiContext } from "@/server/api/http";

const METADATA_MAX_BYTES = 64 * 1024;
const METADATA_TIMEOUT_MS = 5_000;
/** Registered clients nobody connected are deleted after this long. */
const UNUSED_CLIENT_MS = 24 * 60 * 60_000;
/** lastUsedAt of a grant is written at most this often. */
const TOUCH_EVERY_MS = 60_000;

/** The issuer: the app's base URL, with no trailing slash. */
export function issuer(): string {
  return appBaseUrl().replace(/\/+$/, "");
}

/** The canonical URL of the MCP endpoint, the only resource tokens are for. */
export function mcpResource(): string {
  return issuer() + MCP_PATH;
}

export interface ResolvedClient {
  id: string;
  clientId: string;
  kind: "metadata" | "registered";
  name: string;
  redirectUris: string[];
  clientUri: string | null;
}

export class OAuthFailure extends Error {
  constructor(
    public readonly error: string,
    public readonly description: string,
    public readonly status = 400
  ) {
    super(description);
    this.name = "OAuthFailure";
  }
}

function toResolved(row: {
  id: string;
  clientId: string;
  kind: string;
  name: string;
  redirectUris: string;
  clientUri: string | null;
}): ResolvedClient {
  let uris: string[] = [];
  try {
    const parsed = JSON.parse(row.redirectUris);
    if (Array.isArray(parsed)) uris = parsed.filter((u): u is string => typeof u === "string");
  } catch {
    uris = [];
  }
  return {
    id: row.id,
    clientId: row.clientId,
    kind: row.kind === "metadata" ? "metadata" : "registered",
    name: row.name,
    redirectUris: uris,
    clientUri: row.clientUri,
  };
}

/**
 * The client for a client_id: a registered one from the database, or the
 * Client ID Metadata Document at that URL (fetched with the outgoing-request
 * guard, cached for an hour, and used for a day when fetching it fails).
 * Throws OAuthFailure("invalid_client") when there is none.
 */
export async function resolveClient(clientId: string): Promise<ResolvedClient> {
  const row = await prisma.oAuthClient.findUnique({ where: { clientId } });
  if (!isMetadataClientId(clientId)) {
    if (!row || row.kind !== "registered") throw new OAuthFailure("invalid_client", "Unknown client.", 401);
    return toResolved(row);
  }
  const age = row?.fetchedAt ? Date.now() - row.fetchedAt.getTime() : Infinity;
  if (row && age < METADATA_TTL_MS) return toResolved(row);

  const res = await requestJson(clientId, { maxBytes: METADATA_MAX_BYTES, timeoutMs: METADATA_TIMEOUT_MS });
  const read = res.status === 200 && res.json ? readClientMetadata(res.json, clientId) : null;
  if (!read || !read.ok) {
    if (row && age < METADATA_STALE_MS) return toResolved(row);
    const why = read && !read.ok ? read.reason : res.error ?? `HTTP ${res.status}`;
    throw new OAuthFailure("invalid_client", `The client metadata document can not be used: ${why}`, 401);
  }
  const data = {
    kind: "metadata",
    name: read.value.name,
    redirectUris: JSON.stringify(read.value.redirectUris),
    clientUri: read.value.clientUri,
    fetchedAt: new Date(),
  };
  const saved = await prisma.oAuthClient.upsert({ where: { clientId }, create: { clientId, ...data }, update: data });
  return toResolved(saved);
}

/** Dynamic client registration (RFC 7591), deprecated in MCP but still used. */
export async function registerClient(body: unknown) {
  const read = readClientMetadata(body, null);
  if (!read.ok) throw new OAuthFailure("invalid_client_metadata", read.reason);
  // Registration is open, so clients nobody ever connected do not pile up.
  await prisma.oAuthClient.deleteMany({
    where: { kind: "registered", createdAt: { lt: new Date(Date.now() - UNUSED_CLIENT_MS) }, grants: { none: {} } },
  });
  const clientId = generateClientId();
  const row = await prisma.oAuthClient.create({
    data: {
      clientId,
      kind: "registered",
      name: read.value.name,
      redirectUris: JSON.stringify(read.value.redirectUris),
      clientUri: read.value.clientUri,
    },
  });
  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(row.createdAt.getTime() / 1000),
    client_name: read.value.name,
    redirect_uris: read.value.redirectUris,
    ...(read.value.clientUri ? { client_uri: read.value.clientUri } : {}),
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  };
}

/**
 * Records the user's consent and issues a one-time code. One grant per user
 * and client: connecting again replaces its scope and ends its old tokens.
 */
export async function createAuthorization(input: {
  userId: string;
  client: ResolvedClient;
  scope: OAuthScope;
  redirectUri: string;
  codeChallenge: string;
}): Promise<{ code: string; grantId: string; reconnected: boolean }> {
  const code = generateSecret(CODE_PREFIX);
  return prisma.$transaction(async (tx) => {
    const existing = await tx.oAuthGrant.findFirst({
      where: { userId: input.userId, clientId: input.client.id, revokedAt: null },
      select: { id: true },
    });
    let grantId: string;
    if (existing) {
      grantId = existing.id;
      await tx.oAuthToken.deleteMany({ where: { grantId } });
      await tx.oAuthGrant.update({ where: { id: grantId }, data: { scopes: input.scope } });
    } else {
      const grant = await tx.oAuthGrant.create({
        data: { userId: input.userId, clientId: input.client.id, scopes: input.scope },
        select: { id: true },
      });
      grantId = grant.id;
    }
    await tx.oAuthToken.create({
      data: {
        grantId,
        kind: "code",
        tokenHash: hashToken(code),
        expiresAt: new Date(Date.now() + CODE_TTL_MS),
        redirectUri: input.redirectUri,
        codeChallenge: input.codeChallenge,
      },
    });
    return { code, grantId, reconnected: !!existing };
  });
}

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

async function issueTokens(grantId: string, scope: string): Promise<TokenResponse> {
  const access = generateSecret(ACCESS_PREFIX);
  const refresh = generateSecret(REFRESH_PREFIX);
  const now = Date.now();
  await prisma.oAuthToken.createMany({
    data: [
      { grantId, kind: "access", tokenHash: hashToken(access), expiresAt: new Date(now + ACCESS_TTL_MS) },
      { grantId, kind: "refresh", tokenHash: hashToken(refresh), expiresAt: new Date(now + REFRESH_TTL_MS) },
    ],
  });
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: Math.floor(ACCESS_TTL_MS / 1000),
    refresh_token: refresh,
    scope: scope === "write" ? "read write" : "read",
  };
}

/** A code or refresh token presented twice: end every token of its grant (RFC 9700). */
async function revokeGrantTokens(grantId: string): Promise<void> {
  await prisma.oAuthToken.deleteMany({ where: { grantId } });
}

const invalidGrant = (why: string) => new OAuthFailure("invalid_grant", why);

async function findLiveGrantToken(raw: string, kind: "code" | "refresh") {
  const token = await prisma.oAuthToken.findUnique({
    where: { tokenHash: hashToken(raw) },
    include: {
      grant: {
        include: {
          client: { select: { clientId: true } },
          user: { select: { deactivatedAt: true } },
        },
      },
    },
  });
  if (!token || token.kind !== kind) return null;
  return token;
}

/** grant_type=authorization_code. */
export async function exchangeCode(input: {
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
}): Promise<TokenResponse> {
  const token = await findLiveGrantToken(input.code, "code");
  if (!token) throw invalidGrant("The code is not valid.");
  if (token.usedAt) {
    await revokeGrantTokens(token.grantId);
    throw invalidGrant("The code was already used.");
  }
  // Spend the code first, whatever happens next, so it never works twice.
  const spent = await prisma.oAuthToken.updateMany({ where: { id: token.id, usedAt: null }, data: { usedAt: new Date() } });
  if (spent.count === 0) {
    await revokeGrantTokens(token.grantId);
    throw invalidGrant("The code was already used.");
  }
  const { grant } = token;
  if (token.expiresAt.getTime() < Date.now()) throw invalidGrant("The code has expired.");
  if (grant.client.clientId !== input.clientId) throw invalidGrant("The code was issued to another client.");
  if (token.redirectUri !== input.redirectUri) throw invalidGrant("redirect_uri does not match the authorization request.");
  if (!token.codeChallenge || !pkceMatches(input.codeVerifier, token.codeChallenge)) {
    throw invalidGrant("code_verifier does not match the code challenge.");
  }
  if (grant.revokedAt || grant.user.deactivatedAt) throw invalidGrant("The app is no longer connected.");
  return issueTokens(grant.id, grant.scopes);
}

/** grant_type=refresh_token: a new access token and a new refresh token (rotation). */
export async function refreshTokens(input: { refreshToken: string; clientId: string }): Promise<TokenResponse> {
  const token = await findLiveGrantToken(input.refreshToken, "refresh");
  if (!token) throw invalidGrant("The refresh token is not valid.");
  const { grant } = token;
  if (grant.client.clientId !== input.clientId) throw invalidGrant("The refresh token was issued to another client.");
  if (token.usedAt) {
    await revokeGrantTokens(grant.id);
    throw invalidGrant("The refresh token was already used.");
  }
  const spent = await prisma.oAuthToken.updateMany({ where: { id: token.id, usedAt: null }, data: { usedAt: new Date() } });
  if (spent.count === 0) {
    await revokeGrantTokens(grant.id);
    throw invalidGrant("The refresh token was already used.");
  }
  if (token.expiresAt.getTime() < Date.now()) throw invalidGrant("The refresh token has expired.");
  if (grant.revokedAt || grant.user.deactivatedAt) throw invalidGrant("The app is no longer connected.");
  // Spent refresh tokens are kept until they expire, to notice reuse; old
  // access tokens of the grant go now.
  await prisma.oAuthToken.deleteMany({ where: { grantId: grant.id, kind: { in: ["access", "code"] } } });
  return issueTokens(grant.id, grant.scopes);
}

/** RFC 7009: revoking an access or refresh token ends every token of its grant. */
export async function revokeToken(raw: string): Promise<void> {
  if (!raw) return;
  const token = await prisma.oAuthToken.findUnique({ where: { tokenHash: hashToken(raw) }, select: { grantId: true, kind: true } });
  if (token && token.kind !== "code") await revokeGrantTokens(token.grantId);
}

/** The context for an MCP request with an OAuth access token, or null. */
export async function authenticateAccessToken(raw: string): Promise<ApiContext | null> {
  const token = await prisma.oAuthToken.findUnique({
    where: { tokenHash: hashToken(raw) },
    include: {
      grant: {
        include: {
          client: { select: { name: true } },
          user: { select: { id: true, username: true, displayName: true, role: true, deactivatedAt: true } },
        },
      },
    },
  });
  if (!token || token.kind !== "access" || token.expiresAt.getTime() < Date.now()) return null;
  const { grant } = token;
  if (grant.revokedAt || grant.user.deactivatedAt) return null;
  const now = Date.now();
  if (!grant.lastUsedAt || now - grant.lastUsedAt.getTime() > TOUCH_EVERY_MS) {
    void prisma.oAuthGrant.update({ where: { id: grant.id }, data: { lastUsedAt: new Date(now) } }).catch(() => undefined);
  }
  const { deactivatedAt: _deactivated, ...user } = grant.user;
  void _deactivated;
  return {
    user,
    // The grant stands in for a token: its id keys the rate limit, its client
    // names who acted, its scope decides the tools.
    token: { id: `oauth:${grant.id}`, name: grant.client.name, scopes: grant.scopes, expiresAt: token.expiresAt },
  };
}

/** Deletes expired codes and tokens; run from the hourly cleanup job. */
export async function pruneOAuthTokens(now: Date = new Date()): Promise<number> {
  const { count } = await prisma.oAuthToken.deleteMany({ where: { expiresAt: { lt: now } } });
  return count;
}

export interface ConnectedApp {
  id: string;
  name: string;
  clientId: string;
  clientUri: string | null;
  kind: "metadata" | "registered";
  scopes: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

/** The apps a user has connected and not disconnected. */
export async function connectedApps(userId: string): Promise<ConnectedApp[]> {
  const grants = await prisma.oAuthGrant.findMany({
    where: { userId, revokedAt: null },
    orderBy: { createdAt: "desc" },
    include: { client: { select: { name: true, clientId: true, clientUri: true, kind: true } } },
  });
  return grants.map((g) => ({
    id: g.id,
    name: g.client.name,
    clientId: g.client.clientId,
    clientUri: g.client.clientUri,
    kind: g.client.kind === "metadata" ? "metadata" : "registered",
    scopes: g.scopes,
    createdAt: g.createdAt,
    lastUsedAt: g.lastUsedAt,
  }));
}

/** Disconnects an app: the grant is revoked and its tokens deleted. Returns its name, or null. */
export async function disconnectApp(userId: string, grantId: string): Promise<string | null> {
  const grant = await prisma.oAuthGrant.findUnique({
    where: { id: grantId },
    select: { userId: true, revokedAt: true, client: { select: { name: true } } },
  });
  if (!grant || grant.userId !== userId || grant.revokedAt) return null;
  await prisma.$transaction([
    prisma.oAuthToken.deleteMany({ where: { grantId } }),
    prisma.oAuthGrant.update({ where: { id: grantId }, data: { revokedAt: new Date() } }),
  ]);
  return grant.client.name;
}
