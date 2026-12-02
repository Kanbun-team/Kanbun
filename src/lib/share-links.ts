// Read-only share link tokens. Pure helpers (no database), so they can be
// unit tested: format, hashing, constant-time comparison, the link URL and
// expiry.
//
// A share token is `ksh_` followed by 64 hex characters (32 random bytes). It
// is the only credential in /share/<token> and can read nothing but that one
// board, read only. Only its SHA-256 hash is stored.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const SHARE_TOKEN_PREFIX = "ksh_";
const SHARE_TOKEN_RE = /^ksh_[0-9a-f]{64}$/;
/** Characters kept in clear text so the UI can tell one link from the next. */
const VISIBLE_CHARS = SHARE_TOKEN_PREFIX.length + 6;

/** The share view's path; the token follows it. */
export const SHARE_PATH = "/share/";

/** Expiry choices in days; 0 means the link does not expire. */
export const SHARE_EXPIRY_DAYS = [0, 7, 30, 90] as const;
export type ShareExpiryDays = (typeof SHARE_EXPIRY_DAYS)[number];

const DAY_MS = 86_400_000;

export function generateShareToken(): string {
  return SHARE_TOKEN_PREFIX + randomBytes(32).toString("hex");
}

export function hashShareToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function shareTokenPrefix(token: string): string {
  return token.slice(0, VISIBLE_CHARS);
}

export function isShareTokenFormat(value: string): boolean {
  return SHARE_TOKEN_RE.test(value);
}

/** The token from the path segment, or null when it is not a share token. */
export function parseShareToken(segment: string | null | undefined): string | null {
  if (!segment) return null;
  let value: string;
  try {
    value = decodeURIComponent(segment);
  } catch {
    return null;
  }
  return isShareTokenFormat(value) ? value : null;
}

/**
 * Whether a stored hash belongs to `token`, compared in constant time. The
 * database looks the row up by hash; this keeps the final comparison
 * independent of where the two values first differ.
 */
export function shareTokenMatches(token: string, storedHash: string): boolean {
  const a = Buffer.from(hashShareToken(token), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

/** The share URL for a base URL like https://kanbun.example.com. */
export function shareUrl(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${SHARE_PATH}${token}`;
}

export function isShareExpiryDays(value: number): value is ShareExpiryDays {
  return (SHARE_EXPIRY_DAYS as readonly number[]).includes(value);
}

/** When a link made at `now` with this expiry stops working (null: never). */
export function shareExpiresAt(days: ShareExpiryDays, now: Date = new Date()): Date | null {
  return days === 0 ? null : new Date(now.getTime() + days * DAY_MS);
}

/**
 * The expiry a link was made with, from its dates, so "New link" keeps it:
 * the closest choice to the time between creation and expiry.
 */
export function shareExpiryOf(createdAt: Date, expiresAt: Date | null): ShareExpiryDays {
  if (!expiresAt) return 0;
  const days = (expiresAt.getTime() - createdAt.getTime()) / DAY_MS;
  let best: ShareExpiryDays = SHARE_EXPIRY_DAYS[1];
  for (const choice of SHARE_EXPIRY_DAYS) {
    if (choice !== 0 && Math.abs(choice - days) < Math.abs(best - days)) best = choice;
  }
  return best;
}

export function isShareExpired(expiresAt: Date | null, now: Date = new Date()): boolean {
  return expiresAt !== null && expiresAt.getTime() <= now.getTime();
}
