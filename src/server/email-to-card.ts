// Email to card: polls each board's IMAP mailbox and turns every unseen
// message into a card in the chosen column. Run by the `email-to-card`
// background job (src/server/jobs/index.ts); one mailbox per board, set up in
// board settings (src/server/email-to-card-actions.ts).
//
// Per message: the Message-ID (or a hash of the raw message) is recorded in
// the same transaction that creates the card, under a unique index, so a
// message never becomes two cards, even when a poll is interrupted before
// the message was marked as read or two polls overlap. The message is then
// flagged \Seen on the server. Nothing is ever sent back: no replies, no
// bounces, no moves or deletes.
//
// A mailbox signs in with a password or, for Gmail and Microsoft 365, with
// OAuth2 (src/server/mail-oauth.ts). Both the password and the refresh token
// are credentials: stored encrypted (secret-box, their own purpose keys) and
// decrypted only to sign in. The connection goes to an
// address that was resolved and checked here (the SSRF guard: public
// addresses only unless WEBHOOK_ALLOW_PRIVATE=1), with TLS verified against
// the host name. A mailbox whose polls fail EMAIL_FAILURE_LIMIT times in a
// row is switched off; each failure is in the audit log and shown in
// settings.

import dns from "node:dns";
import { isIP } from "node:net";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db-local";
import { decryptFor, encryptFor } from "@/lib/secret-box";
import { publishBoard } from "@/lib/realtime";
import { allowPrivateTargets, isBlockedAddress } from "@/lib/webhooks";
import {
  DEFAULT_FOLDER,
  EMAIL_FAILURE_LIMIT,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_MESSAGES_PER_POLL,
  MESSAGE_RECORD_DAYS,
  checkMailHost,
  errorText,
  isMailboxSecurity,
  mailToCard,
  maxMessageBytes,
  messageKey,
  nextCheckAt,
  type MailboxSecurity,
} from "@/lib/email-to-card";
import { MAIL_OAUTH_IMAP, MAIL_OAUTH_LABEL, isMailOauthProvider, mailOauthConfig } from "@/lib/mail-oauth";
import {
  MailOauthError,
  cacheMailToken,
  cachedMailToken,
  decryptMailboxToken,
  encryptMailboxToken,
  forgetMailToken,
  refreshMailToken,
} from "@/server/mail-oauth";
import { audit } from "@/server/audit";
import { logActivity } from "@/server/activity";
import { maxAttachmentBytes } from "@/server/attachment-storage";
import { runEnterColumnRules, publishRuleRuns, type RuleRun } from "@/server/automations";

const PASSWORD_PURPOSE = "imap-password-v1";

export function encryptMailboxPassword(password: string): string {
  return encryptFor(PASSWORD_PURPOSE, password);
}

/** Null when AUTH_SECRET changed since the password was saved. */
export function decryptMailboxPassword(stored: string): string | null {
  return decryptFor(PASSWORD_PURPOSE, stored);
}

// ---------------------------------------------------------------------------
// The IMAP session: a small interface, so tests can stand in for the server
// ---------------------------------------------------------------------------

export interface MailboxConnection {
  host: string;
  port: number;
  security: MailboxSecurity;
  username: string;
  /** One of the two: a password, or an OAuth2 access token. */
  password?: string;
  accessToken?: string;
  folder: string;
  /** Largest message (or literal) accepted from the server, in bytes. */
  maxBytes: number;
}

export interface MessageInfo {
  uid: number;
  size: number;
  messageId: string | null;
}

export interface MailSession {
  /** Unseen messages in the folder, oldest first, at most `limit`. */
  unseen(limit: number): Promise<MessageInfo[]>;
  /** How many unseen messages the folder holds. */
  countUnseen(): Promise<number>;
  /** The raw message (RFC 5322 source). Does not mark it as read. */
  source(uid: number): Promise<Buffer>;
  markSeen(uid: number): Promise<void>;
  close(): Promise<void>;
}

export type MailConnector = (c: MailboxConnection) => Promise<MailSession>;

/** A failure that is not worth retrying soon: shown as it is. */
class MailboxError extends Error {
  constructor(
    message: string,
    readonly kind: string
  ) {
    super(message);
  }
}

/**
 * Resolves `host` and returns the address to connect to. Every address the
 * name resolves to must be public (unless private targets are allowed), as
 * for webhooks: the checked address is the one connected to.
 */
export async function resolveMailHost(host: string, allowPrivate = allowPrivateTargets()): Promise<string> {
  const check = checkMailHost(host, allowPrivate);
  if (!check.ok) {
    throw new MailboxError(
      check.reason === "private" ? "The host is a private or reserved address." : "The host name is not valid.",
      "connection"
    );
  }
  if (isIP(check.host)) return check.host;
  const list = await dns.promises.lookup(check.host, { all: true, verbatim: true });
  if (list.length === 0) throw new MailboxError("No address found for the host.", "connection");
  if (!allowPrivate && list.some((a) => isBlockedAddress(a.address))) {
    throw new MailboxError("The host resolves to a private or reserved address.", "connection");
  }
  return list[0].address;
}

/** The real connector: imapflow over TLS (implicit or STARTTLS, never cleartext). */
export const imapConnector: MailConnector = async (c) => {
  const address = await resolveMailHost(c.host);
  const { ImapFlow } = await import("imapflow");
  const client = new ImapFlow({
    host: address,
    port: c.port,
    secure: c.security === "tls",
    // STARTTLS is required: the password must never cross the wire in clear.
    doSTARTTLS: c.security === "starttls" ? true : undefined,
    // Certificates are checked against the name that was typed, not the address.
    servername: isIP(c.host) ? undefined : c.host,
    auth: c.accessToken ? { user: c.username, accessToken: c.accessToken } : { user: c.username, pass: c.password },
    logger: false,
    disableAutoIdle: true,
    clientInfo: { name: "Kanbun" },
    connectionTimeout: 20_000,
    greetingTimeout: 16_000,
    socketTimeout: 60_000,
    maxLiteralSize: c.maxBytes,
    maxResponseSize: c.maxBytes + 1024 * 1024,
  });
  // A dropped connection is reported by the command that was running.
  client.on("error", () => {});
  await client.connect();
  let lock: { release: () => void } | null = null;
  try {
    lock = await client.getMailboxLock(c.folder);
  } catch (err) {
    await client.logout().catch(() => client.close());
    throw new MailboxError(`The folder "${c.folder}" can not be opened: ${errorText(err)}`, "folder");
  }
  return {
    async unseen(limit) {
      const uids = (await client.search({ seen: false }, { uid: true })) || [];
      const pick = [...uids].sort((a, b) => a - b).slice(0, limit);
      if (pick.length === 0) return [];
      const info: MessageInfo[] = [];
      for await (const m of client.fetch(pick.join(","), { uid: true, size: true, envelope: true }, { uid: true })) {
        info.push({ uid: m.uid, size: m.size ?? 0, messageId: m.envelope?.messageId ?? null });
      }
      return info.sort((a, b) => a.uid - b.uid);
    },
    async countUnseen() {
      return ((await client.search({ seen: false }, { uid: true })) || []).length;
    },
    async source(uid) {
      const m = await client.fetchOne(String(uid), { source: true }, { uid: true });
      if (!m || !m.source) throw new MailboxError("The message is gone from the server.", "parse");
      return m.source;
    },
    async markSeen(uid) {
      await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
    },
    async close() {
      lock?.release();
      await client.logout().catch(() => client.close());
    },
  };
};

// ---------------------------------------------------------------------------
// One message -> one card
// ---------------------------------------------------------------------------

type Db = PrismaClient;

interface MailboxRow {
  id: string;
  boardId: string;
  columnId: string | null;
  username: string;
}

/** Where a message's card goes, and how the message is remembered. */
export interface MailTarget {
  boardId: string;
  column: { id: string; name: string };
  /**
   * Records the message, first thing in the card's transaction: a unique
   * violation here means it already is a card. Returns a function that links
   * the record to the new card.
   */
  claim(tx: Prisma.TransactionClient): Promise<(cardId: string) => Promise<unknown>>;
}

interface ParsedAttachment {
  filename?: string;
  contentType: string;
  size: number;
  content: Buffer;
}

export interface ParsedMessage {
  messageId?: string;
  /** Addresses in the recipient headers; used by inbound addresses only. */
  recipients?: string[];
  subject?: string;
  from?: { value: { name?: string; address?: string }[] };
  text?: string;
  attachments: ParsedAttachment[];
}

/** Email addresses in parsed header values, which are address objects, text or lists of either. */
function addressesIn(value: unknown): string[] {
  if (!value) return [];
  if (typeof value === "string") return value.split(",").map((v) => v.trim()).filter(Boolean);
  if (Array.isArray(value)) return value.flatMap(addressesIn);
  const v = value as { value?: unknown; address?: unknown; group?: unknown };
  if (typeof v.address === "string" && v.address) return [v.address];
  return [...addressesIn(v.value), ...addressesIn(v.group)];
}

export async function parseMessage(source: Buffer): Promise<ParsedMessage> {
  const { simpleParser } = await import("mailparser");
  // Links are left as text: the card renderer makes http(s) links itself.
  const parsed = await simpleParser(source, { skipTextLinks: true, skipTextToHtml: true, skipImageLinks: true });
  return {
    messageId: parsed.messageId,
    recipients: addressesIn(["to", "cc", "bcc", "delivered-to", "x-original-to", "envelope-to"].map((h) => parsed.headers.get(h))),
    subject: parsed.subject,
    from: parsed.from ? { value: parsed.from.value } : undefined,
    text: parsed.text,
    attachments: parsed.attachments.map((a) => ({
      filename: a.filename,
      contentType: a.contentType,
      size: a.size ?? a.content.length,
      content: a.content,
    })),
  };
}

const isUniqueViolation = (err: unknown) => (err as { code?: string } | null)?.code === "P2002";

export type MessageOutcome =
  | { kind: "created"; cardId: string; attachments: number }
  | { kind: "duplicate" }
  | { kind: "skipped"; reason: string };

/**
 * Creates the card for one parsed message, unless the target already has a
 * record of it. The record, the card, its history entry ("created from
 * an email") and the column's automation rules are one transaction.
 * Attachments within the size limit are stored afterwards.
 */
export async function createCardFromMail(
  db: Db,
  target: MailTarget,
  mail: ParsedMessage
): Promise<{ outcome: MessageOutcome; runs: RuleRun[]; title?: string }> {
  const { boardId, column } = target;
  const maxBytes = maxAttachmentBytes();
  const files = mail.attachments.filter((a) => a.content.length > 0);
  const keep: ParsedAttachment[] = [];
  const skipped: string[] = [];
  for (const a of files) {
    const name = a.filename || "attachment";
    if (a.content.length > maxBytes) skipped.push(`${name} (too large)`);
    else if (keep.length >= MAX_ATTACHMENTS_PER_MESSAGE) skipped.push(name);
    else keep.push(a);
  }
  const first = mail.from?.value[0];
  const card = mailToCard(
    { subject: mail.subject, text: mail.text, from: first ? { name: first.name, address: first.address } : null },
    skipped
  );

  let created: { id: string; title: string; runs: RuleRun[] } | null;
  try {
    created = await db.$transaction(async (tx) => {
      // The record comes first: a second worker with the same message stops here.
      const link = await target.claim(tx);
      const last = await tx.taskCard.findFirst({
        where: { columnId: column.id },
        orderBy: { position: "desc" },
        select: { position: true },
      });
      const row = await tx.taskCard.create({
        data: {
          columnId: column.id,
          title: card.title,
          description: card.description,
          position: (last?.position ?? -1) + 1,
          createdById: null,
        },
        select: { id: true, title: true },
      });
      await link(row.id);
      await tx.taskCardMoveEvent.create({
        data: { cardId: row.id, cardTitle: row.title, boardId, toColumnName: column.name, userId: null },
      });
      await logActivity(
        {
          cardId: row.id,
          boardId,
          actorId: null,
          type: "createdByEmail",
          data: { column: column.name, columnId: column.id, ...(card.sender ? { from: card.sender } : {}) },
        },
        tx
      );
      const runs = await runEnterColumnRules(tx as Prisma.TransactionClient, {
        cardId: row.id,
        boardId,
        columnId: column.id,
        actorId: null,
      });
      return { ...row, runs };
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { outcome: { kind: "duplicate" }, runs: [] };
    throw err;
  }

  let stored = 0;
  if (keep.length) {
    const { writeCardAttachment } = await import("@/server/attachment-files");
    for (const a of keep) {
      const r = await writeCardAttachment({
        cardId: created.id,
        boardId,
        uploaderId: null,
        fileName: a.filename || "attachment",
        declaredType: a.contentType,
        bytes: new Uint8Array(a.content),
        history: false,
      });
      if ("attachment" in r) stored++;
    }
  }
  return { outcome: { kind: "created", cardId: created.id, attachments: stored }, runs: created.runs, title: created.title };
}

function mailboxTarget(mailbox: MailboxRow, column: { id: string; name: string }, key: string): MailTarget {
  return {
    boardId: mailbox.boardId,
    column,
    async claim(tx) {
      const record = await tx.boardMailboxMessage.create({ data: { mailboxId: mailbox.id, messageId: key }, select: { id: true } });
      return (cardId) => tx.boardMailboxMessage.update({ where: { id: record.id }, data: { cardId } });
    },
  };
}

/** Records a message that was not turned into a card, so it is not tried again. */
async function recordSkipped(db: Db, mailboxId: string, key: string): Promise<void> {
  await db.boardMailboxMessage.create({ data: { mailboxId, messageId: key } }).catch((err) => {
    if (!isUniqueViolation(err)) throw err;
  });
}

// ---------------------------------------------------------------------------
// Polling
// ---------------------------------------------------------------------------

const mailboxSelect = {
  id: true,
  boardId: true,
  host: true,
  port: true,
  security: true,
  username: true,
  authType: true,
  passwordEnc: true,
  oauthTokenEnc: true,
  folder: true,
  columnId: true,
  enabled: true,
  lastCheckedAt: true,
  failureCount: true,
  column: { select: { id: true, name: true, boardId: true } },
  board: { select: { name: true } },
} as const;

type LoadedMailbox = Prisma.BoardMailboxGetPayload<{ select: typeof mailboxSelect }>;

const target = (m: { id: string; username: string; host: string }) => ({
  type: "mailbox",
  id: m.id,
  name: `${m.username}@${m.host}`,
});

export interface PollResult {
  ok: boolean;
  created: number;
  skipped: number;
  error: string | null;
}

/**
 * The connection details for a stored mailbox, or a reason it can not be
 * used. An OAuth2 mailbox gets an access token here, and keeps the new refresh
 * token when the provider rotates it.
 */
async function connectionFor(db: Db, m: LoadedMailbox, fetcher?: typeof fetch): Promise<MailboxConnection | MailboxError> {
  const common = {
    username: m.username,
    folder: m.folder || DEFAULT_FOLDER,
    maxBytes: maxMessageBytes(maxAttachmentBytes()),
  };
  if (!isMailOauthProvider(m.authType)) {
    const password = decryptMailboxPassword(m.passwordEnc);
    if (password === null) {
      return new MailboxError("The password can not be read (AUTH_SECRET changed?). Enter it again.", "password");
    }
    return {
      ...common,
      host: m.host,
      port: m.port,
      security: isMailboxSecurity(m.security) ? m.security : "tls",
      password,
    };
  }

  const config = mailOauthConfig(m.authType);
  if (!config) {
    return new MailboxError(`Sign-in with ${MAIL_OAUTH_LABEL[m.authType]} is no longer set up on this instance.`, "oauth");
  }
  const stored = m.oauthTokenEnc ?? "";
  const refreshToken = decryptMailboxToken(stored);
  if (refreshToken === null) {
    return new MailboxError("The saved sign-in can not be read (AUTH_SECRET changed?). Connect the mailbox again.", "expired");
  }
  let accessToken = cachedMailToken(m.id, stored);
  if (!accessToken) {
    let tokens;
    try {
      tokens = await refreshMailToken(config, refreshToken, fetcher);
    } catch (err) {
      if (!(err instanceof MailOauthError)) throw err;
      return new MailboxError(err.message, err.kind === "client" ? "oauth" : err.kind);
    }
    let current = stored;
    if (tokens.refreshToken && tokens.refreshToken !== refreshToken) {
      current = encryptMailboxToken(tokens.refreshToken);
      // Not when someone signed in again meanwhile: theirs is newer.
      await db.boardMailbox.updateMany({ where: { id: m.id, oauthTokenEnc: stored }, data: { oauthTokenEnc: current } });
    }
    cacheMailToken(m.id, current, tokens);
    accessToken = tokens.accessToken;
  }
  // The provider's own server, whatever the row says: the token goes nowhere else.
  return { ...common, ...MAIL_OAUTH_IMAP[m.authType], accessToken };
}

/** The error text of a failed connection, without credentials. */
function connectionError(err: unknown, conn: MailboxConnection, mailboxId: string): string {
  if (conn.accessToken && (err as { authenticationFailed?: boolean } | null)?.authenticationFailed) {
    forgetMailToken(mailboxId);
    return "Sign-in failed: check that the address belongs to the account you signed in with, and that IMAP is on for it.";
  }
  return errorText(err, [conn.password ?? "", conn.accessToken ?? ""]);
}

function kindOf(err: unknown): string {
  if (err instanceof MailboxError) return err.kind;
  if ((err as { authenticationFailed?: boolean } | null)?.authenticationFailed) return "auth";
  return "connection";
}

/** A failed poll: counted, audited, and after EMAIL_FAILURE_LIMIT in a row the mailbox is switched off. */
async function recordFailure(db: Db, m: LoadedMailbox, kind: string, error: string): Promise<void> {
  const saved = await db.boardMailbox
    .update({
      where: { id: m.id },
      data: { failureCount: { increment: 1 }, lastError: error },
      select: { failureCount: true, enabled: true },
    })
    .catch(() => null);
  if (!saved) return; // deleted meanwhile
  await audit({ action: "emailToCard.failure", target: target(m), details: { boardId: m.boardId, kind, error }, ip: null });
  if (saved.enabled && saved.failureCount >= EMAIL_FAILURE_LIMIT) {
    await switchOff(db, m, `failed ${saved.failureCount} times in a row`);
  }
}

async function switchOff(db: Db, m: LoadedMailbox, reason: string): Promise<void> {
  const off = await db.boardMailbox.updateMany({ where: { id: m.id, enabled: true }, data: { enabled: false } });
  if (off.count !== 1) return;
  console.warn(`[email-to-card] mailbox ${m.id} switched off: ${reason}`);
  await audit({ action: "emailToCard.disable", target: target(m), details: { boardId: m.boardId, automatic: true, reason }, ip: null });
}

/** A message that could not become a card: in the audit log and the status, not counted as a failed poll. */
async function recordMessageProblem(db: Db, m: LoadedMailbox, kind: string, error: string, uid: number): Promise<void> {
  await db.boardMailbox.update({ where: { id: m.id }, data: { lastError: error } }).catch(() => null);
  await audit({ action: "emailToCard.failure", target: target(m), details: { boardId: m.boardId, kind, error, uid }, ip: null });
}

/**
 * Checks one mailbox now: signs in, turns up to MAX_MESSAGES_PER_POLL unseen
 * messages into cards and marks them as read. Claims the run first with a
 * conditional update on lastCheckedAt, so two workers never poll the same
 * mailbox at once. Never throws.
 */
export async function pollMailbox(
  mailboxId: string,
  opts: { db?: Db; connect?: MailConnector; now?: Date; fetch?: typeof fetch } = {}
): Promise<PollResult | null> {
  const db = opts.db ?? prisma;
  const connect = opts.connect ?? imapConnector;
  const now = opts.now ?? new Date();
  const m = await db.boardMailbox.findUnique({ where: { id: mailboxId }, select: mailboxSelect });
  if (!m || !m.enabled) return null;
  const claimed = await db.boardMailbox.updateMany({
    where: { id: m.id, enabled: true, lastCheckedAt: m.lastCheckedAt },
    data: { lastCheckedAt: now },
  });
  if (claimed.count !== 1) return null;

  const result: PollResult = { ok: false, created: 0, skipped: 0, error: null };
  const column = m.column && m.column.boardId === m.boardId ? m.column : null;
  if (!column) {
    // The column was deleted: there is nowhere to put cards. Not a server
    // problem, so no retries: off until someone picks a column.
    result.error = "The target column no longer exists. Choose another column and switch the mailbox on again.";
    await db.boardMailbox.update({ where: { id: m.id }, data: { lastError: result.error } });
    await audit({ action: "emailToCard.failure", target: target(m), details: { boardId: m.boardId, kind: "column", error: result.error }, ip: null });
    await switchOff(db, m, "no target column");
    return result;
  }
  const conn = await connectionFor(db, m, opts.fetch);
  if (conn instanceof MailboxError) {
    result.error = conn.message;
    await recordFailure(db, m, conn.kind, conn.message);
    // Trying again can not help until someone signs in again.
    if (conn.kind === "expired") await switchOff(db, m, "the sign-in expired or was revoked");
    return result;
  }

  let session: MailSession | null = null;
  const runs: RuleRun[] = [];
  const newCards: { id: string; title: string; sender: string }[] = [];
  let messageProblem: string | null = null;
  try {
    session = await connect(conn);
    const messages = await session.unseen(MAX_MESSAGES_PER_POLL);
    for (const msg of messages) {
      // Known Message-ID: a card was made before (or the message was
      // skipped) but marking it as read did not happen. Mark it now.
      const idKey = messageKey(msg.messageId, "");
      if (idKey.startsWith("mid:")) {
        const known = await db.boardMailboxMessage.findUnique({
          where: { mailboxId_messageId: { mailboxId: m.id, messageId: idKey } },
          select: { id: true },
        });
        if (known) {
          await session.markSeen(msg.uid);
          continue;
        }
      }
      if (msg.size > conn.maxBytes) {
        const error = `A message of ${Math.round(msg.size / 1024 / 1024)} MB was not turned into a card: it is larger than ${Math.round(conn.maxBytes / 1024 / 1024)} MB.`;
        messageProblem = error;
        result.skipped++;
        await recordSkipped(db, m.id, messageKey(msg.messageId, `uid:${msg.uid}:size:${msg.size}`));
        await recordMessageProblem(db, m, "oversize", error, msg.uid);
        await session.markSeen(msg.uid);
        continue;
      }
      const source = await session.source(msg.uid);
      let mail: ParsedMessage;
      try {
        mail = await parseMessage(source);
      } catch (err) {
        const error = `A message could not be read: ${errorText(err)}`;
        messageProblem = error;
        result.skipped++;
        await recordSkipped(db, m.id, messageKey(msg.messageId, source));
        await recordMessageProblem(db, m, "parse", error, msg.uid);
        await session.markSeen(msg.uid);
        continue;
      }
      const key = messageKey(mail.messageId ?? msg.messageId, source);
      const made = await createCardFromMail(db, mailboxTarget(m, column, key), mail);
      runs.push(...made.runs);
      if (made.outcome.kind === "created") {
        result.created++;
        const first = mail.from?.value[0];
        newCards.push({ id: made.outcome.cardId, title: made.title ?? "", sender: first?.name || first?.address || "" });
      }
      await session.markSeen(msg.uid);
    }
    result.ok = true;
  } catch (err) {
    result.error = connectionError(err, conn, m.id);
    await recordFailure(db, m, kindOf(err), result.error);
  } finally {
    await session?.close().catch(() => {});
  }

  if (result.ok) {
    await db.boardMailbox
      .update({
        where: { id: m.id },
        data: { failureCount: 0, lastSuccessAt: now, ...(messageProblem ? { lastError: messageProblem } : { lastError: null }) },
      })
      .catch(() => null);
    result.error = messageProblem;
  }
  if (newCards.length) await announceMailCards(db, m.boardId, newCards, runs);
  return result;
}

/** Live updates, webhooks, chat and watcher notifications for new cards, as for cards made in the app. */
export async function announceMailCards(db: Db, boardId: string, cards: { id: string; title: string; sender: string }[], runs: RuleRun[]) {
  const [{ emitBoardEvent }, { notifyNewCards }] = await Promise.all([import("@/server/webhooks"), import("@/server/watchers")]);
  for (const c of cards) emitBoardEvent(boardId, "card.created", { cardId: c.id, actorId: null }, db);
  for (const c of cards) {
    await notifyNewCards(boardId, [{ id: c.id, title: c.title }], { id: null, name: c.sender || "Email" }).catch((err) =>
      console.error("[email-to-card] notify", err)
    );
  }
  await publishRuleRuns(runs, db);
  publishBoard(boardId);
}

/**
 * The background job: polls every enabled mailbox that is due (every
 * POLL_INTERVAL_MS, longer after failures), one after the other, and prunes
 * old dedupe records.
 */
export async function runEmailToCard(
  opts: { db?: Db; connect?: MailConnector; now?: Date; fetch?: typeof fetch } = {}
): Promise<void> {
  const db = opts.db ?? prisma;
  const now = opts.now ?? new Date();
  const mailboxes = await db.boardMailbox.findMany({
    where: { enabled: true },
    select: { id: true, lastCheckedAt: true, failureCount: true },
    orderBy: { lastCheckedAt: "asc" },
  });
  for (const m of mailboxes) {
    if (nextCheckAt(m.lastCheckedAt, m.failureCount) > now.getTime()) continue;
    await pollMailbox(m.id, { ...opts, db, now }).catch((err) => console.error("[email-to-card] poll crashed", m.id, err));
  }
  const cutoff = new Date(now.getTime() - MESSAGE_RECORD_DAYS * 24 * 60 * 60 * 1000);
  await db.boardMailboxMessage.deleteMany({ where: { createdAt: { lt: cutoff } } });
  await db.boardInboundMessage.deleteMany({ where: { createdAt: { lt: cutoff } } });
}

/**
 * The "Test connection" button: signs in, opens the folder and counts unseen
 * messages, without changing anything (no card, nothing marked as read).
 */
export async function testMailbox(
  mailboxId: string,
  opts: { db?: Db; connect?: MailConnector; fetch?: typeof fetch } = {}
): Promise<{ ok: true; unseen: number } | { ok: false; error: string }> {
  const db = opts.db ?? prisma;
  const m = await db.boardMailbox.findUnique({ where: { id: mailboxId }, select: mailboxSelect });
  if (!m) return { ok: false, error: "The mailbox no longer exists." };
  const conn = await connectionFor(db, m, opts.fetch);
  if (conn instanceof MailboxError) return { ok: false, error: conn.message };
  let session: MailSession | null = null;
  try {
    session = await (opts.connect ?? imapConnector)(conn);
    return { ok: true, unseen: await session.countUnseen() };
  } catch (err) {
    return { ok: false, error: connectionError(err, conn, m.id) };
  } finally {
    await session?.close().catch(() => {});
  }
}
