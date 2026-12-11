// OAuth2 for IMAP mailboxes, server side: the authorization URL, the sealed
// state of a sign-in that is in progress, the token requests and the access
// token cache. The
// providers are in src/lib/mail-oauth.ts, the connect flow in
// src/server/mail-oauth-connect.ts.
//
// The refresh token is a credential: stored encrypted (its own purpose key),
// sent only to the provider's token endpoint, and never shown, logged or
// exported. Access tokens are kept in memory only.

import { createHash, randomBytes } from "node:crypto";
import { decryptFor, encryptFor } from "@/lib/secret-box";
import type { MailOauthConfig, MailOauthProvider } from "@/lib/mail-oauth";

const TOKEN_PURPOSE = "imap-oauth-token-v1";
const STATE_PURPOSE = "imap-oauth-state-v1";

export function encryptMailboxToken(token: string): string {
  return encryptFor(TOKEN_PURPOSE, token);
}

/** Null when AUTH_SECRET changed since the token was saved. */
export function decryptMailboxToken(stored: string): string | null {
  return decryptFor(TOKEN_PURPOSE, stored);
}

// ---------------------------------------------------------------------------
// A sign-in in progress, kept in an encrypted cookie
// ---------------------------------------------------------------------------

export const MAIL_OAUTH_COOKIE = "kanbun-mail-oauth";
/** How long the sign-in at the provider may take. */
export const MAIL_OAUTH_STATE_MS = 10 * 60 * 1000;

export interface PendingMailOauth {
  state: string;
  verifier: string;
  provider: MailOauthProvider;
  userId: string;
  boardId: string;
  columnId: string;
  username: string;
  folder: string;
}

export function newPendingMailOauth(rest: Omit<PendingMailOauth, "state" | "verifier">): PendingMailOauth {
  return { ...rest, state: randomBytes(24).toString("base64url"), verifier: randomBytes(48).toString("base64url") };
}

export function sealPendingMailOauth(pending: PendingMailOauth, now = Date.now()): string {
  return encryptFor(STATE_PURPOSE, JSON.stringify({ ...pending, expires: now + MAIL_OAUTH_STATE_MS }));
}

/** Null when the cookie is missing, not ours or too old. */
export function openPendingMailOauth(sealed: string | undefined, now = Date.now()): PendingMailOauth | null {
  const plain = sealed ? decryptFor(STATE_PURPOSE, sealed) : null;
  if (!plain) return null;
  const { expires, ...pending } = JSON.parse(plain) as PendingMailOauth & { expires: number };
  return expires > now ? pending : null;
}

// ---------------------------------------------------------------------------
// Going to the provider
// ---------------------------------------------------------------------------

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** Where the browser goes to sign in and allow access to the mailbox. */
export function mailOauthAuthorizeUrl(
  config: MailOauthConfig,
  opts: { redirectUri: string; state: string; verifier: string; address: string }
): string {
  const url = new URL(config.authorizeUrl);
  const params: Record<string, string> = {
    client_id: config.clientId,
    redirect_uri: opts.redirectUri,
    response_type: "code",
    scope: config.scope,
    state: opts.state,
    code_challenge: pkceChallenge(opts.verifier),
    code_challenge_method: "S256",
    // Google gives a refresh token for offline access, and a new one only
    // when consent is asked again. Microsoft: no address hint, because the
    // address may be a shared mailbox, which nobody signs in as.
    ...(config.provider === "google"
      ? { access_type: "offline", prompt: "consent", login_hint: opts.address }
      : { prompt: "select_account" }),
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

// ---------------------------------------------------------------------------
// The token endpoint
// ---------------------------------------------------------------------------

export type MailOauthErrorKind =
  /** The grant is gone (expired or revoked): only signing in again helps. */
  | "expired"
  /** The instance's client id or secret is refused. */
  | "client"
  | "connection";

export class MailOauthError extends Error {
  constructor(
    message: string,
    readonly kind: MailOauthErrorKind
  ) {
    super(message);
  }
}

export interface MailTokens {
  accessToken: string;
  /** Seconds until the access token expires. */
  expiresIn: number;
  /** Absent when the provider keeps the current one (Google on a refresh). */
  refreshToken: string | null;
  /** The scopes granted, when the provider says. */
  scope: string | null;
}

async function requestTokens(
  config: MailOauthConfig,
  params: Record<string, string>,
  fetcher: typeof fetch
): Promise<MailTokens> {
  let res: Response;
  let body: Record<string, unknown>;
  try {
    res = await fetcher(config.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...params }).toString(),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    body = ((await res.json()) ?? {}) as Record<string, unknown>;
  } catch (err) {
    throw new MailOauthError(`The sign-in server can not be reached: ${(err as Error).message}`, "connection");
  }
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);
  const accessToken = text(body.access_token);
  if (res.ok && accessToken) {
    return {
      accessToken,
      expiresIn: Number(body.expires_in) || 0,
      refreshToken: text(body.refresh_token),
      scope: text(body.scope),
    };
  }
  const code = text(body.error) ?? `HTTP ${res.status}`;
  if (code === "invalid_grant" || code === "interaction_required") {
    throw new MailOauthError("The sign-in has expired or was revoked. Connect the mailbox again.", "expired");
  }
  if (code === "invalid_client" || code === "unauthorized_client") {
    throw new MailOauthError(
      "The sign-in server refused Kanbun's client ID or secret. The instance administrator has to check them (secrets can expire).",
      "client"
    );
  }
  // Only the error code: descriptions can carry account details and trace ids.
  throw new MailOauthError(`The sign-in server answered ${code.slice(0, 80)}.`, "connection");
}

/** Trades the code from the callback for tokens. */
export function exchangeMailCode(
  config: MailOauthConfig,
  opts: { code: string; verifier: string; redirectUri: string },
  fetcher: typeof fetch = fetch
): Promise<MailTokens> {
  return requestTokens(
    config,
    { grant_type: "authorization_code", code: opts.code, code_verifier: opts.verifier, redirect_uri: opts.redirectUri },
    fetcher
  );
}

export function refreshMailToken(
  config: MailOauthConfig,
  refreshToken: string,
  fetcher: typeof fetch = fetch
): Promise<MailTokens> {
  return requestTokens(config, { grant_type: "refresh_token", refresh_token: refreshToken }, fetcher);
}

// ---------------------------------------------------------------------------
// Access tokens, in memory
// ---------------------------------------------------------------------------

/** A token is not used in its last minutes, so it can not expire mid-check. */
const EXPIRY_MARGIN_MS = 5 * 60 * 1000;

const globalForTokens = globalThis as unknown as {
  __kanbunMailTokens?: Map<string, { accessToken: string; until: number; from: string }>;
};
const cache = (globalForTokens.__kanbunMailTokens ??= new Map());

/** The cached access token of a mailbox, only while its refresh token is still the one it came from. */
export function cachedMailToken(mailboxId: string, storedToken: string, now = Date.now()): string | null {
  const hit = cache.get(mailboxId);
  return hit && hit.from === storedToken && hit.until > now ? hit.accessToken : null;
}

export function cacheMailToken(mailboxId: string, storedToken: string, tokens: MailTokens, now = Date.now()): void {
  cache.set(mailboxId, {
    accessToken: tokens.accessToken,
    from: storedToken,
    until: now + tokens.expiresIn * 1000 - EXPIRY_MARGIN_MS,
  });
}

export function forgetMailToken(mailboxId: string): void {
  cache.delete(mailboxId);
}
