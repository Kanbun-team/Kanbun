// Email to card: pure helpers shared by the IMAP poller
// (src/server/email-to-card.ts), the board settings actions and the tests.
// How a parsed message becomes a card's title and description, the key that
// dedupes messages, the host checks (SSRF) and the failure backoff. No Node
// network or database access here.

import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { isBlockedAddress } from "@/lib/webhooks";

export const MAILBOX_SECURITY = ["tls", "starttls"] as const;
export type MailboxSecurity = (typeof MAILBOX_SECURITY)[number];

export const DEFAULT_PORT: Record<MailboxSecurity, number> = { tls: 993, starttls: 143 };
export const DEFAULT_FOLDER = "INBOX";

/** Failed polls in a row (connection, sign-in, folder) after which the mailbox is switched off. */
export const EMAIL_FAILURE_LIMIT = 10;
/** How often an enabled mailbox is checked when all is well. */
export const POLL_INTERVAL_MS = 2 * 60 * 1000;
/** After a failure the next check waits longer: 2, 4, 8, ... minutes, at most an hour. */
export const MAX_BACKOFF_MS = 60 * 60 * 1000;
/** Messages turned into cards per mailbox and poll; the rest wait for the next poll. */
export const MAX_MESSAGES_PER_POLL = 25;
/** Attachments kept per message; the rest are listed in the description. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 20;
/** Dedupe records are kept this long (the message is also marked as read on the server). */
export const MESSAGE_RECORD_DAYS = 180;

/** Card title and description limits, as for cards made in the app. */
export const TITLE_MAX = 200;
export const DESCRIPTION_MAX = 20_000;

export const NO_SUBJECT = "(no subject)";

export function isMailboxSecurity(value: string): value is MailboxSecurity {
  return (MAILBOX_SECURITY as readonly string[]).includes(value);
}

/** The largest message read at all, in bytes: attachments plus some room for text and encoding. */
export function maxMessageBytes(maxAttachmentBytes: number): number {
  // Base64 grows attachments by a third; a message may carry a few of them.
  return Math.max(25 * 1024 * 1024, Math.ceil(maxAttachmentBytes * 1.4) + 1024 * 1024);
}

/** When an enabled mailbox is due to be checked again. */
export function nextCheckAt(lastCheckedAt: Date | null, failureCount: number): number {
  if (!lastCheckedAt) return 0;
  const wait = failureCount > 0 ? Math.min(POLL_INTERVAL_MS * 2 ** (failureCount - 1), MAX_BACKOFF_MS) : POLL_INTERVAL_MS;
  return lastCheckedAt.getTime() + wait;
}

// ---------------------------------------------------------------------------
// Host checks (SSRF): the same rules as webhook URLs, see src/lib/webhooks.ts
// ---------------------------------------------------------------------------

export type HostCheck = { ok: true; host: string } | { ok: false; reason: "invalid" | "private" };

const HOSTNAME_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.?$/i;

/**
 * Syntax and literal checks for the IMAP host, done when it is saved and
 * before every connection. Host names are resolved and checked again when
 * connecting (src/server/email-to-card.ts), since DNS answers can change.
 */
export function checkMailHost(raw: string, allowPrivate = false): HostCheck {
  const host = raw.trim().replace(/^\[|\]$/g, "");
  if (!host) return { ok: false, reason: "invalid" };
  const literal = isIP(host) !== 0;
  if (!literal && !HOSTNAME_RE.test(host)) return { ok: false, reason: "invalid" };
  if (!allowPrivate) {
    if (literal && isBlockedAddress(host)) return { ok: false, reason: "private" };
    const lower = host.toLowerCase().replace(/\.$/, "");
    if (lower === "localhost" || lower.endsWith(".localhost")) return { ok: false, reason: "private" };
  }
  return { ok: true, host: literal ? host : host.toLowerCase().replace(/\.$/, "") };
}

// ---------------------------------------------------------------------------
// Message -> card
// ---------------------------------------------------------------------------

/** The parts of a parsed message (mailparser's ParsedMail) that a card uses. */
export interface MailInput {
  messageId?: string | null;
  subject?: string | null;
  from?: { name?: string | null; address?: string | null } | null;
  date?: Date | null;
  /** The text/plain body; mailparser derives it from the HTML part when there is none. */
  text?: string | null;
  attachments?: { filename?: string | null; size: number }[];
}

export interface MailCard {
  title: string;
  description: string | null;
  /** "Name <address>" or the address, for the card history. */
  sender: string | null;
}

// Control and bidi override characters; tab and newline stay.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g;

function oneLine(value: string): string {
  return value.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
}

/** Escapes characters the Markdown renderer gives meaning, for text set inside a sentence. */
export function escapeMarkdownInline(value: string): string {
  return value.replace(/([\\`*_~[\]()#<>!|])/g, "\\$1");
}

export function senderOf(from: MailInput["from"]): string | null {
  if (!from) return null;
  const name = oneLine(from.name ?? "");
  const address = oneLine(from.address ?? "");
  if (name && address && name !== address) return `${name} <${address}>`;
  return address || name || null;
}

/** Card title: the subject on one line, at most TITLE_MAX characters. */
export function mailTitle(subject: string | null | undefined): string {
  const title = oneLine(subject ?? "");
  if (!title) return NO_SUBJECT;
  return title.length <= TITLE_MAX ? title : title.slice(0, TITLE_MAX - 1).trimEnd() + "…";
}

/**
 * The body as card Markdown. The text part is used as it is (the card
 * renderer escapes all HTML, see src/lib/markdown.ts); an HTML-only message
 * arrives here already converted to text by the parser, so no markup from the
 * mail reaches the card. Line endings are normalised, control characters
 * dropped and runs of blank lines collapsed.
 */
export function mailBody(text: string | null | undefined): string {
  return (text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL, "")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Title and description for a message. The description starts with who sent
 * it, then the body, then a note about attachments that were not kept.
 * Trimmed to DESCRIPTION_MAX characters.
 */
export function mailToCard(mail: MailInput, skipped: string[] = []): MailCard {
  const sender = senderOf(mail.from);
  const parts: string[] = [];
  if (sender) parts.push(`**From:** ${escapeMarkdownInline(sender)}`);
  const body = mailBody(mail.text);
  if (body) parts.push(body);
  if (skipped.length) {
    parts.push(`**Attachments not kept:** ${skipped.map((s) => escapeMarkdownInline(oneLine(s))).join(", ")}`);
  }
  let description = parts.join("\n\n");
  if (description.length > DESCRIPTION_MAX) {
    const note = "\n\n(Message shortened.)";
    description = description.slice(0, DESCRIPTION_MAX - note.length).trimEnd() + note;
  }
  return { title: mailTitle(mail.subject), description: description || null, sender };
}

/**
 * The dedupe key: the Message-ID header (angle brackets and case of the
 * domain part ignored), or, for a message without one, a hash of its raw
 * source, which stays the same when the same message is fetched again.
 */
export function messageKey(messageId: string | null | undefined, source: Uint8Array | string): string {
  const id = (messageId ?? "").trim().replace(/^<|>$/g, "").trim();
  if (id && id.length <= 900 && !/\s/.test(id)) {
    const at = id.lastIndexOf("@");
    return "mid:" + (at > 0 ? id.slice(0, at) + "@" + id.slice(at + 1).toLowerCase() : id);
  }
  return "sha256:" + createHash("sha256").update(source).digest("hex");
}

/** Short text for the "last error" status and the audit log, without the password. */
export function errorText(err: unknown, secrets: string[] = []): string {
  const e = err as { message?: unknown; responseText?: unknown; code?: unknown; authenticationFailed?: unknown } | null;
  let text: string;
  if (e && e.authenticationFailed) text = "Sign-in failed: check the username and password.";
  else if (e && typeof e.responseText === "string" && e.responseText) text = e.responseText;
  else if (e && typeof e.message === "string" && e.message) text = e.message;
  else text = String(err);
  if (e && typeof e.code === "string" && !text.includes(e.code)) text = `${text} (${e.code})`;
  for (const s of secrets) if (s) text = text.split(s).join("***");
  return oneLine(text).slice(0, 300);
}
