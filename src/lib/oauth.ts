// OAuth sign-in for the MCP endpoint (docs/MCP.md): pure helpers, no database,
// so they can be unit tested. Kanbun is an OAuth 2.1 authorization server for
// its own /api/mcp and nothing else.
//
// - Authorization code with PKCE (S256 only), public clients only
//   (token_endpoint_auth_method "none").
// - Clients are identified by a Client ID Metadata Document (an https URL that
//   Kanbun fetches) or registered through dynamic client registration.
// - Scopes are "read" and "write", like personal access tokens; write
//   includes read.
// - Codes, access tokens and refresh tokens are random strings with a prefix;
//   only their SHA-256 hash is stored (hashToken from ./api-tokens).

import { createHash, randomBytes } from "node:crypto";

export const CODE_PREFIX = "kbc_";
export const ACCESS_PREFIX = "kba_";
export const REFRESH_PREFIX = "kbr_";
export const CLIENT_PREFIX = "kbo_";

const ACCESS_RE = /^kba_[0-9a-f]{64}$/;

export const CODE_TTL_MS = 60_000;
export const ACCESS_TTL_MS = 60 * 60_000;
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;
/** How long a fetched Client ID Metadata Document is used before it is fetched again. */
export const METADATA_TTL_MS = 60 * 60_000;
/** A cached document is still used this long when fetching it again fails. */
export const METADATA_STALE_MS = 24 * 60 * 60_000;

export const OAUTH_SCOPES = ["read", "write"] as const;
export type OAuthScope = (typeof OAUTH_SCOPES)[number];

/** Paths, relative to the app's base URL. */
export const OAUTH_PATHS = {
  authorize: "/oauth/authorize",
  token: "/api/oauth/token",
  register: "/api/oauth/register",
  revoke: "/api/oauth/revoke",
  resourceMetadata: "/.well-known/oauth-protected-resource/api/mcp",
  serverMetadata: "/.well-known/oauth-authorization-server",
} as const;

export function generateSecret(prefix: string): string {
  return prefix + randomBytes(32).toString("hex");
}

export function generateClientId(): string {
  return CLIENT_PREFIX + randomBytes(16).toString("hex");
}

export function isAccessTokenFormat(value: string): boolean {
  return ACCESS_RE.test(value);
}

/** The OAuth access token from `Authorization: Bearer kba_...`, else null. */
export function parseOAuthBearer(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  return match && isAccessTokenFormat(match[1]) ? match[1] : null;
}

/**
 * The scope a request asks for, from a space-separated `scope` parameter:
 * "write" when it names write, "read" when it names read, or `fallback` when
 * it names neither (no scope, or only scopes Kanbun does not know, such as
 * offline_access: refresh tokens are always issued).
 */
export function requestedScope(raw: string | null | undefined, fallback: OAuthScope = "write"): OAuthScope {
  const parts = (raw ?? "").split(/\s+/).filter(Boolean);
  if (parts.includes("write")) return "write";
  if (parts.includes("read")) return "read";
  return fallback;
}

/** The scope string sent back in token responses: write includes read. */
export function scopeString(scope: string): string {
  return scope === "write" ? "read write" : "read";
}

/** PKCE (RFC 7636) S256: BASE64URL(SHA256(verifier)) equals the challenge. */
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const digest = createHash("sha256").update(verifier, "ascii").digest("base64url");
  return digest === challenge;
}

export function isValidChallenge(challenge: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(challenge);
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function isLoopbackRedirect(value: string): boolean {
  const url = parseUrl(value);
  return !!url && url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Whether a redirect URI may be registered: https, or http on a loopback
 * address (apps on the user's own computer, RFC 8252), or a private-use
 * scheme like `cursor://` (native apps). No fragments, no credentials.
 */
export function isAllowedRedirectUri(value: string): boolean {
  if (value.length > 2000) return false;
  const url = parseUrl(value);
  if (!url || url.hash || url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  if (url.protocol === "http:") return LOOPBACK_HOSTS.has(url.hostname);
  // Private-use URI schemes of native apps (RFC 8252 7.1): a dotted or plain
  // name, never schemes a browser would run or open.
  const scheme = url.protocol.slice(0, -1);
  return /^[a-z][a-z0-9+.-]*$/.test(scheme) && !["javascript", "data", "file", "blob", "vbscript", "about", "ftp", "ws", "wss"].includes(scheme);
}

/**
 * Whether the redirect URI of a request matches one the client registered:
 * exactly, or for loopback addresses with any port (RFC 8252 7.3), the
 * scheme, host, path and query still exact.
 */
export function redirectUriMatches(requested: string, registered: readonly string[]): boolean {
  if (registered.includes(requested)) return true;
  if (!isLoopbackRedirect(requested)) return false;
  const want = parseUrl(requested)!;
  return registered.some((r) => {
    if (!isLoopbackRedirect(r)) return false;
    const have = parseUrl(r)!;
    return have.hostname === want.hostname && have.pathname === want.pathname && have.search === want.search;
  });
}

/** Whether a client_id is the URL of a Client ID Metadata Document. */
export function isMetadataClientId(value: string): boolean {
  if (value.length > 2000) return false;
  const url = parseUrl(value);
  return !!url && url.protocol === "https:" && url.pathname !== "/" && !url.hash && !url.username && !url.password;
}

export interface ClientMetadata {
  name: string;
  redirectUris: string[];
  clientUri: string | null;
}

/**
 * Checks a fetched Client ID Metadata Document (or a registration request,
 * with `expectedClientId` null): its client_id equals the URL it came from,
 * it has redirect URIs Kanbun accepts, and it is a public client.
 * Returns the parts Kanbun keeps, or a reason for refusing it.
 */
export function readClientMetadata(
  doc: unknown,
  expectedClientId: string | null
): { ok: true; value: ClientMetadata } | { ok: false; reason: string } {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return { ok: false, reason: "The client metadata is not a JSON object." };
  const d = doc as Record<string, unknown>;
  if (expectedClientId !== null && d.client_id !== expectedClientId) {
    return { ok: false, reason: "client_id in the document does not match its URL." };
  }
  const uris = d.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 20) {
    return { ok: false, reason: "redirect_uris must list 1 to 20 addresses." };
  }
  for (const u of uris) {
    if (typeof u !== "string" || !isAllowedRedirectUri(u)) return { ok: false, reason: "A redirect URI is not allowed." };
  }
  const method = d.token_endpoint_auth_method;
  if (method !== undefined && method !== "none") {
    return { ok: false, reason: "Only public clients (token_endpoint_auth_method none) are supported." };
  }
  const grants = d.grant_types;
  if (grants !== undefined && (!Array.isArray(grants) || !grants.includes("authorization_code"))) {
    return { ok: false, reason: "grant_types must include authorization_code." };
  }
  const rawName = typeof d.client_name === "string" ? d.client_name.replace(/[\u0000-\u001f\u007f]/g, "").trim() : "";
  const fallbackName = expectedClientId ? new URL(expectedClientId).hostname : "";
  const name = (rawName || fallbackName || "Unnamed app").slice(0, 100);
  const clientUri =
    typeof d.client_uri === "string" && parseUrl(d.client_uri)?.protocol === "https:" ? d.client_uri.slice(0, 500) : null;
  return { ok: true, value: { name, redirectUris: uris as string[], clientUri } };
}

/** The host a consent screen names for a client: where it sends the code. */
export function redirectHost(uri: string): string {
  const url = parseUrl(uri);
  if (!url) return uri;
  return url.host || url.protocol.slice(0, -1);
}

/**
 * Whether the `resource` parameter (RFC 8707) names this MCP endpoint. A
 * missing parameter is accepted (older clients), anything else must match
 * the canonical URL, ignoring one trailing slash.
 */
export function resourceMatches(raw: string | null | undefined, canonical: string): boolean {
  if (raw === null || raw === undefined || raw === "") return true;
  const strip = (s: string) => (s.endsWith("/") ? s.slice(0, -1) : s);
  return strip(raw) === strip(canonical);
}

/** The redirect back to the client with the code or an error (and iss, RFC 9207). */
export function authorizationRedirect(
  redirectUri: string,
  params: Record<string, string | null | undefined>,
  issuer: string
): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined) url.searchParams.set(key, value);
  }
  url.searchParams.set("iss", issuer);
  return url.toString();
}

/** RFC 8414 metadata of the authorization server. */
export function serverMetadata(base: string) {
  return {
    issuer: base,
    authorization_endpoint: base + OAUTH_PATHS.authorize,
    token_endpoint: base + OAUTH_PATHS.token,
    registration_endpoint: base + OAUTH_PATHS.register,
    revocation_endpoint: base + OAUTH_PATHS.revoke,
    scopes_supported: [...OAUTH_SCOPES, "offline_access"],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: "https://github.com/Kanbun-team/Kanbun/blob/main/docs/MCP.md",
  };
}

/** RFC 9728 metadata of the protected resource (the MCP endpoint). */
export function resourceMetadata(base: string, resource: string) {
  return {
    resource,
    authorization_servers: [base],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Kanbun",
    resource_documentation: "https://github.com/Kanbun-team/Kanbun/blob/main/docs/MCP.md",
  };
}

/** The WWW-Authenticate challenge of the MCP endpoint. */
export function bearerChallenge(
  base: string,
  opts: { error?: "invalid_token" | "insufficient_scope"; description?: string } = {}
): string {
  const parts = [`resource_metadata="${base}${OAUTH_PATHS.resourceMetadata}"`, `scope="read write"`];
  if (opts.error) parts.push(`error="${opts.error}"`);
  if (opts.description) parts.push(`error_description="${opts.description.replace(/["\\]/g, "")}"`);
  return `Bearer ${parts.join(", ")}`;
}
