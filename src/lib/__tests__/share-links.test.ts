import { describe, expect, it } from "vitest";
import {
  SHARE_EXPIRY_DAYS,
  generateShareToken,
  hashShareToken,
  isShareExpired,
  isShareExpiryDays,
  isShareTokenFormat,
  parseShareToken,
  shareExpiresAt,
  shareExpiryOf,
  shareTokenMatches,
  shareTokenPrefix,
  shareUrl,
} from "@/lib/share-links";

describe("share link tokens", () => {
  it("are ksh_ plus 64 random hex characters", () => {
    const a = generateShareToken();
    const b = generateShareToken();
    expect(a).toMatch(/^ksh_[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
    expect(isShareTokenFormat(a)).toBe(true);
  });

  it("hash to SHA-256 hex and compare in constant time", () => {
    const token = generateShareToken();
    const hash = hashShareToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token.slice(4));
    expect(shareTokenMatches(token, hash)).toBe(true);
    expect(shareTokenMatches(generateShareToken(), hash)).toBe(false);
    expect(shareTokenMatches(token, "")).toBe(false);
    expect(shareTokenMatches(token, "abc")).toBe(false);
  });

  it("keep a short prefix for the UI", () => {
    const token = generateShareToken();
    expect(shareTokenPrefix(token)).toBe(token.slice(0, 10));
  });

  it("parse only well-formed tokens", () => {
    const token = generateShareToken();
    expect(parseShareToken(token)).toBe(token);
    expect(parseShareToken(encodeURIComponent(token))).toBe(token);
    expect(parseShareToken(token.toUpperCase())).toBeNull();
    expect(parseShareToken(token + "0")).toBeNull();
    expect(parseShareToken("kcal_" + "0".repeat(64))).toBeNull();
    expect(parseShareToken("%E0%A4%A")).toBeNull();
    expect(parseShareToken("")).toBeNull();
    expect(parseShareToken(null)).toBeNull();
  });

  it("build the share URL from the base URL", () => {
    expect(shareUrl("https://kanbun.example.com/", "ksh_x")).toBe("https://kanbun.example.com/share/ksh_x");
    expect(shareUrl("http://localhost:3000", "ksh_x")).toBe("http://localhost:3000/share/ksh_x");
  });
});

describe("share link expiry", () => {
  const now = new Date("2026-12-03T10:00:00.000Z");

  it("offers never, 7, 30 and 90 days", () => {
    expect([...SHARE_EXPIRY_DAYS]).toEqual([0, 7, 30, 90]);
    expect(isShareExpiryDays(30)).toBe(true);
    expect(isShareExpiryDays(31)).toBe(false);
  });

  it("computes the expiry date, none for never", () => {
    expect(shareExpiresAt(0, now)).toBeNull();
    expect(shareExpiresAt(7, now)?.toISOString()).toBe("2026-12-10T10:00:00.000Z");
  });

  it("recovers the expiry a link was made with", () => {
    for (const days of SHARE_EXPIRY_DAYS) expect(shareExpiryOf(now, shareExpiresAt(days, now))).toBe(days);
    expect(shareExpiryOf(now, null)).toBe(0);
  });

  it("is expired from the expiry moment on", () => {
    expect(isShareExpired(null, now)).toBe(false);
    expect(isShareExpired(new Date(now.getTime() + 1), now)).toBe(false);
    expect(isShareExpired(now, now)).toBe(true);
  });
});
