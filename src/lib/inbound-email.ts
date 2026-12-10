// Inbound email address per board: pure helpers shared by the endpoint
// (src/server/inbound-http.ts), the board settings actions and the tests. The
// instance's configuration, the address tokens, how a mail service proves it
// may post here, and what each service's payload looks like. No database or
// network access.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** The path segment after /api/inbound/email/, one per payload format. */
export const INBOUND_PROVIDERS = ["raw", "postmark", "mailgun-mime", "ses"] as const;
export type InboundProvider = (typeof INBOUND_PROVIDERS)[number];

export const MIN_SECRET_LENGTH = 24;
/** Boards one message can reach, however many addresses it names. */
export const MAX_ADDRESSES_PER_MESSAGE = 5;
/** Cards one address makes per window; more is answered "try again later". */
export const MESSAGES_PER_ADDRESS = 100;
export const ADDRESS_WINDOW_MS = 60 * 60 * 1000;
/** How old a Mailgun signature may be; Mailgun retries a message for 8 hours. */
export const SIGNATURE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function isInboundProvider(value: string): value is InboundProvider {
  return (INBOUND_PROVIDERS as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface InboundConfig {
  /** The mail domain the service receives for, lower case. */
  domain: string;
  /** What the service sends as the HTTP Basic password (or a bearer token). */
  secret: string;
  /** Mailgun's HTTP webhook signing key, to accept its signature instead. */
  mailgunKey: string | null;
}

const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])$/;

/** Null (the feature is off) unless both a valid domain and a long enough secret are set. */
export function inboundConfig(env: Record<string, string | undefined> = process.env): InboundConfig | null {
  const domain = (env.INBOUND_EMAIL_DOMAIN ?? "").trim().toLowerCase().replace(/^@/, "").replace(/\.$/, "");
  const secret = (env.INBOUND_EMAIL_SECRET ?? "").trim();
  if (!DOMAIN_RE.test(domain) || secret.length < MIN_SECRET_LENGTH) return null;
  return { domain, secret, mailgunKey: env.INBOUND_EMAIL_MAILGUN_SIGNING_KEY?.trim() || null };
}

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

// 32 characters, so a random byte maps onto them without bias.
const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const TOKEN_RE = /^card-[a-z2-7]{20}$/;

/** The local part of a new address: 100 random bits, lower case (mail addresses lose case). */
export function generateInboundToken(): string {
  return "card-" + Array.from(randomBytes(20), (b) => ALPHABET[b % 32]).join("");
}

export function inboundAddress(token: string, domain: string): string {
  return `${token}@${domain}`;
}

/**
 * The token in an address of this instance's domain, or null. Accepts
 * "Name <address>" and ignores a "+tag" after the token.
 */
export function tokenFromAddress(address: string, domain: string): string | null {
  const bare = (/<([^<>]*)>\s*$/.exec(address)?.[1] ?? address).trim().toLowerCase();
  const at = bare.lastIndexOf("@");
  if (at < 1 || bare.slice(at + 1).replace(/\.$/, "") !== domain) return null;
  const local = bare.slice(0, at).split("+")[0];
  return TOKEN_RE.test(local) ? local : null;
}

/** The distinct tokens among the recipients, at most MAX_ADDRESSES_PER_MESSAGE. */
export function recipientTokens(recipients: string[], domain: string): string[] {
  const tokens = new Set<string>();
  for (const r of recipients) {
    const token = tokenFromAddress(r, domain);
    if (token) tokens.add(token);
  }
  return [...tokens].slice(0, MAX_ADDRESSES_PER_MESSAGE);
}

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest();

/** Constant-time comparison that does not give away the secret's length. */
export function secretMatches(given: string, secret: string): boolean {
  return timingSafeEqual(sha256(given), sha256(secret));
}

/** The secret in an Authorization header: the Basic password (any user name) or a bearer token. */
export function authorizationSecret(header: string | null): string | null {
  const m = /^(basic|bearer)\s+(\S+)\s*$/i.exec(header ?? "");
  if (!m) return null;
  if (m[1].toLowerCase() === "bearer") return m[2];
  const decoded = Buffer.from(m[2], "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  return colon < 0 ? null : decoded.slice(colon + 1);
}

/** Mailgun signs `timestamp + token` with the account's webhook signing key (HMAC-SHA256, hex). */
export function mailgunSignatureValid(
  fields: { timestamp: string; token: string; signature: string },
  key: string,
  now: Date = new Date()
): boolean {
  const { timestamp, token, signature } = fields;
  if (!/^\d{1,12}$/.test(timestamp) || !token || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  if (Math.abs(now.getTime() - Number(timestamp) * 1000) > SIGNATURE_MAX_AGE_MS) return false;
  const expected = createHmac("sha256", key).update(timestamp + token).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

// ---------------------------------------------------------------------------
// Payloads
// ---------------------------------------------------------------------------

/** Only Amazon's own SNS endpoints are called to confirm a subscription. */
export function snsConfirmUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const amazon = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(url.hostname);
  return url.protocol === "https:" && amazon && !url.port && !url.username && !url.password ? url.href : null;
}

/** SES puts the raw message in `content` as text or Base64, depending on the SNS action. */
export function decodeSesContent(content: string): Buffer {
  // A raw message always has a ":" (header lines); Base64 never does.
  return /^[A-Za-z0-9+/=\s]+$/.test(content) ? Buffer.from(content, "base64") : Buffer.from(content, "utf8");
}

export type SesMessage =
  | { kind: "message"; raw: Buffer; recipients: string[] }
  | { kind: "virus" }
  | { kind: "ignore" };

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/**
 * An SES receipt notification (the SNS message, or the whole body with raw
 * message delivery). Throws when a received message carries no content, which
 * is what an S3 action sends.
 */
export function parseSesNotification(value: unknown): SesMessage {
  const n = record(value);
  if (n.notificationType !== "Received") return { kind: "ignore" };
  const receipt = record(n.receipt);
  if (record(receipt.virusVerdict).status === "FAIL") return { kind: "virus" };
  if (typeof n.content !== "string" || !n.content) throw new Error("The notification has no content: use the SNS action.");
  return {
    kind: "message",
    raw: decodeSesContent(n.content),
    recipients: [...strings(receipt.recipients), ...strings(record(n.mail).destination)],
  };
}

export interface PostmarkMail {
  messageId?: string;
  subject?: string;
  from?: { name?: string; address?: string };
  text: string;
  html: string;
  recipients: string[];
  attachments: { filename?: string; contentType: string; content: Buffer }[];
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(record) : []);

/** Postmark's inbound JSON, or null when the body is not one. */
export function parsePostmark(value: unknown): PostmarkMail | null {
  const p = record(value);
  if (typeof p.From !== "string" || typeof p.MessageID !== "string") return null;
  const from = record(p.FromFull);
  // The sender's own Message-ID, so a message forwarded twice is one card.
  const header = list(p.Headers).find((h) => str(h.Name).toLowerCase() === "message-id");
  return {
    messageId: str(header?.Value) || p.MessageID,
    subject: str(p.Subject),
    from: { name: str(from.Name) || str(p.FromName), address: str(from.Email) || p.From },
    text: str(p.TextBody),
    html: str(p.HtmlBody),
    recipients: [
      str(p.OriginalRecipient),
      ...["ToFull", "CcFull", "BccFull"].flatMap((key) => list(p[key]).map((a) => str(a.Email))),
    ].filter(Boolean),
    attachments: list(p.Attachments).map((a) => ({
      filename: str(a.Name) || undefined,
      contentType: str(a.ContentType) || "application/octet-stream",
      content: Buffer.from(str(a.Content), "base64"),
    })),
  };
}
