// Calendar subscription feed tokens. Pure helpers (no database), so they can
// be unit tested: format, hashing, constant-time comparison, the feed URLs.
//
// A feed token is `kcal_` followed by 64 hex characters (32 random bytes).
// It is the only credential in the feed URL and can read nothing but that
// feed. Only its SHA-256 hash is stored.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const FEED_TOKEN_PREFIX = "kcal_";
const FEED_TOKEN_RE = /^kcal_[0-9a-f]{64}$/;
/** Characters kept in clear text so the UI can tell one URL from the next. */
const VISIBLE_CHARS = FEED_TOKEN_PREFIX.length + 6;

/** The feed path; the token goes between it and ".ics". */
export const FEED_PATH = "/api/calendar/";

/** `feedKey` of the personal feed; a board feed's key is the board id. */
export const PERSONAL_FEED_KEY = "personal";

export function generateFeedToken(): string {
  return FEED_TOKEN_PREFIX + randomBytes(32).toString("hex");
}

export function hashFeedToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function feedTokenPrefix(token: string): string {
  return token.slice(0, VISIBLE_CHARS);
}

export function isFeedTokenFormat(value: string): boolean {
  return FEED_TOKEN_RE.test(value);
}

/**
 * The token from the last path segment ("kcal_….ics", the ".ics" optional),
 * or null when it is not a feed token.
 */
export function parseFeedToken(segment: string | null | undefined): string | null {
  if (!segment) return null;
  let value = segment;
  try {
    value = decodeURIComponent(segment);
  } catch {
    return null;
  }
  if (value.toLowerCase().endsWith(".ics")) value = value.slice(0, -4);
  return isFeedTokenFormat(value) ? value : null;
}

/**
 * Whether a stored hash belongs to `token`, compared in constant time. The
 * database looks the row up by hash; this check keeps the final comparison
 * independent of where the two values first differ.
 */
export function feedTokenMatches(token: string, storedHash: string): boolean {
  const a = Buffer.from(hashFeedToken(token), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

/** The https and webcal:// URLs of a feed, for a base URL like https://kanbun.example.com. */
export function feedUrls(baseUrl: string, token: string): { https: string; webcal: string } {
  const https = `${baseUrl.replace(/\/+$/, "")}${FEED_PATH}${token}.ics`;
  // webcal:// is the same address with the scheme swapped; calendar apps
  // fetch it over https (or http for a plain-http instance).
  const webcal = https.replace(/^https?:\/\//i, "webcal://");
  return { https, webcal };
}
