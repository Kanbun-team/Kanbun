// Chat notification deliveries (Slack, Discord, Mattermost, Teams). Works like the
// webhook outbox in src/server/webhooks.ts: `emitChatEvent()` returns at once,
// the formatted message is stored as a pending ChatDelivery row, then sent in
// the background, tried up to MAX_ATTEMPTS times with backoff. Workers claim
// an attempt with a conditional update, so two never send the same attempt;
// the `webhooks` background job picks up whatever a restart left behind. A
// destination that fails CHAT_FAILURE_LIMIT deliveries in a row is switched
// off.
//
// The webhook URL is a credential (anyone with it can post to the channel),
// so it is stored encrypted and decrypted only to send. The request goes
// through the same SSRF guard as board webhooks (src/server/outbound-http.ts).

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db-local";
import { decryptFor, encryptFor } from "@/lib/secret-box";
import { formatDate, isLocale, t, DEFAULT_LOCALE, type DictKey, type Locale } from "@/lib/i18n";
import {
  CHAT_FAILURE_LIMIT,
  CHAT_HISTORY,
  CHAT_TEST_EVENT,
  chatPayload,
  excerpt,
  isChatEvent,
  isChatProvider,
  parseChatEvents,
  type ChatEvent,
  type ChatMessage,
} from "@/lib/chat-notifications";
import { appBaseUrl } from "@/server/email";
import { isHopeless, postJson, type AttemptResult } from "@/server/outbound-http";

export { isChatEvent };

const MAX_ATTEMPTS = 3;
/** Wait before the 2nd and 3rd attempt. */
const BACKOFF_MS = [5_000, 30_000];
const CONCURRENCY = 4;
/** How long a claimed attempt stays reserved; well above the request timeout. */
const LEASE_MS = 60_000;
const BATCH = 20;
const USER_AGENT = "Kanbun-Chat/1.0";
const URL_PURPOSE = "chat-webhook-url-v1";

export function encryptChatUrl(url: string): string {
  return encryptFor(URL_PURPOSE, url);
}

/** Null when AUTH_SECRET changed since the URL was saved. */
export function decryptChatUrl(stored: string): string | null {
  return decryptFor(URL_PURPOSE, stored);
}

export interface ChatEventInput {
  cardId: string;
  actorId?: string | null;
  /** card.moved: the columns. */
  extra?: Record<string, unknown>;
  /** comment.created: the comment to quote. */
  commentId?: string;
  /** card.assigned: who was added. */
  assigneeIds?: string[];
}

/**
 * Queues `event` for every active chat destination of the board subscribed
 * to it. Never throws and never waits for the network.
 */
export function emitChatEvent(boardId: string, event: ChatEvent, input: ChatEventInput, db: PrismaClient = prisma): void {
  void queueChatEvent(db, boardId, event, input).catch((err) => console.error("[chat] emit failed", event, err));
}

const personName = (u: { username: string; displayName: string | null } | null | undefined) =>
  u ? u.displayName || u.username : null;

function cardLink(boardId: string, cardId: string): string {
  return `${appBaseUrl()}/tasks/${boardId}/cards/${cardId}`;
}

function boardLink(boardId: string): string {
  return `${appBaseUrl()}/tasks/${boardId}`;
}

/** The facts of one event, read once and then written in each destination's language. */
interface EventFacts {
  event: ChatEvent;
  board: { id: string; name: string };
  card: { id: string; title: string; column: string; deadline: Date | null };
  actor: string | null;
  from: string | null;
  to: string | null;
  assignees: string[];
  comment: string | null;
}

async function loadFacts(db: PrismaClient, boardId: string, event: ChatEvent, input: ChatEventInput): Promise<EventFacts | null> {
  const card = await db.taskCard.findUnique({
    where: { id: input.cardId },
    select: {
      id: true,
      title: true,
      deadline: true,
      column: { select: { name: true, board: { select: { id: true, name: true } } } },
    },
  });
  if (!card || card.column.board.id !== boardId) return null;
  const [actor, comment, assignees] = await Promise.all([
    input.actorId ? db.user.findUnique({ where: { id: input.actorId }, select: { username: true, displayName: true } }) : null,
    input.commentId ? db.taskCardComment.findUnique({ where: { id: input.commentId }, select: { body: true } }) : null,
    input.assigneeIds?.length
      ? db.user.findMany({ where: { id: { in: input.assigneeIds } }, select: { username: true, displayName: true } })
      : [],
  ]);
  const col = (v: unknown) =>
    v && typeof v === "object" && typeof (v as { columnName?: unknown }).columnName === "string"
      ? (v as { columnName: string }).columnName
      : null;
  return {
    event,
    board: card.column.board,
    card: { id: card.id, title: card.title, column: card.column.name, deadline: card.deadline },
    actor: personName(actor),
    from: col(input.extra?.from),
    to: col(input.extra?.to) ?? card.column.name,
    assignees: assignees.map((u) => personName(u)!),
    comment: comment ? excerpt(comment.body) : null,
  };
}

const HEADLINE: Record<ChatEvent, DictKey> = {
  "card.created": "chatMsg_card_created",
  "card.moved": "chatMsg_card_moved",
  "card.assigned": "chatMsg_card_assigned",
  "comment.created": "chatMsg_comment_created",
  "card.due_soon": "chatMsg_card_due_soon",
};

const fill = (text: string, values: Record<string, string>) =>
  Object.entries(values).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, v), text);

function labels(locale: Locale) {
  return { board: t("chatFieldBoard", locale), column: t("chatFieldColumn", locale) };
}

/** The message for one event in one language. */
export function chatMessage(f: EventFacts, locale: Locale, at: Date = new Date()): ChatMessage {
  const headline = fill(t(HEADLINE[f.event], locale), {
    actor: f.actor ?? t("chatActorKanbun", locale),
    from: f.from ?? "",
    to: f.to ?? "",
    names: f.assignees.join(", "),
    date: f.card.deadline ? formatDate(new Date(f.card.deadline.toISOString().slice(0, 10) + "T12:00:00Z"), locale) : "",
  });
  return {
    headline,
    card: { title: f.card.title, url: cardLink(f.board.id, f.card.id) },
    board: { name: f.board.name, url: boardLink(f.board.id) },
    column: f.card.column,
    quote: f.event === "comment.created" ? f.comment : null,
    labels: labels(locale),
    at,
  };
}

const localeOf = (value: string): Locale => (isLocale(value) ? value : DEFAULT_LOCALE);

// ---------------------------------------------------------------------------
// Queue: pending ChatDelivery rows are the outbox
// ---------------------------------------------------------------------------

/** Attempts per delivery: the test message is tried once. */
const maxAttemptsFor = (event: string) => (event === CHAT_TEST_EVENT ? 1 : MAX_ATTEMPTS);

/** Stores one pending delivery per subscribed destination, then starts sending. Resolves to the number queued. */
export async function queueChatEvent(db: PrismaClient, boardId: string, event: ChatEvent, input: ChatEventInput): Promise<number> {
  const targets = (
    await db.chatWebhook.findMany({ where: { boardId, active: true }, select: { id: true, provider: true, events: true, locale: true } })
  ).filter((c) => isChatProvider(c.provider) && parseChatEvents(c.events).includes(event));
  if (targets.length === 0) return 0;
  // Assigning only people who were already assigned adds no one.
  if (event === "card.assigned" && !input.assigneeIds?.length) return 0;

  const facts = await loadFacts(db, boardId, event, input);
  if (!facts) return 0;
  const now = new Date();
  const rows = targets.map((c) => ({
    id: randomUUID(),
    chatWebhookId: c.id,
    event,
    payload: JSON.stringify(chatPayload(c.provider as Parameters<typeof chatPayload>[0], chatMessage(facts, localeOf(c.locale), now))),
    nextAttemptAt: now,
  }));
  await db.chatDelivery.createMany({ data: rows });
  kickChatQueue(db);
  return rows.length;
}

interface Worker {
  running: Promise<void> | null;
  again: boolean;
}

const globalForWorkers = globalThis as unknown as { __kanbunChatWorkers?: WeakMap<PrismaClient, Worker> };
const workers = (globalForWorkers.__kanbunChatWorkers ??= new WeakMap<PrismaClient, Worker>());

/**
 * Sends every due chat delivery until none is left. Runs right after a
 * delivery is queued, when a retry falls due, and from the `webhooks`
 * background job. A call while the loop runs makes it go round once more.
 */
export function runChatQueue(db: PrismaClient = prisma): Promise<void> {
  let w = workers.get(db);
  if (!w) {
    w = { running: null, again: false };
    workers.set(db, w);
  }
  const worker = w;
  if (worker.running) {
    worker.again = true;
    return worker.running;
  }
  worker.running = (async () => {
    try {
      do {
        worker.again = false;
        await drain(db);
      } while (worker.again);
    } finally {
      worker.running = null;
    }
  })();
  return worker.running;
}

function kickChatQueue(db: PrismaClient): void {
  void runChatQueue(db).catch((err) => console.error("[chat] queue failed", err));
}

const pendingSelect = {
  id: true,
  chatWebhookId: true,
  event: true,
  payload: true,
  attempts: true,
  nextAttemptAt: true,
  error: true,
} as const;

interface PendingRow {
  id: string;
  chatWebhookId: string;
  event: string;
  payload: string | null;
  attempts: number;
  nextAttemptAt: Date | null;
  error: string | null;
}

async function drain(db: PrismaClient): Promise<void> {
  for (let round = 0; round < 50; round++) {
    const due = await db.chatDelivery.findMany({
      where: { status: "pending", nextAttemptAt: { lte: new Date() } },
      orderBy: { nextAttemptAt: "asc" },
      take: BATCH,
      select: pendingSelect,
    });
    if (due.length === 0) return;
    let next = 0;
    const lane = async () => {
      while (next < due.length) {
        const row = due[next++];
        await attempt(db, row).catch((err) => console.error("[chat] delivery crashed", row.id, err));
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, due.length) }, lane));
    if (due.length < BATCH) return;
  }
}

/** Sends a stored message to a destination's (encrypted) URL. */
export function sendChat(urlEnc: string, body: string): Promise<AttemptResult> {
  const url = decryptChatUrl(urlEnc);
  if (!url) {
    return Promise.resolve({
      ok: false,
      status: null,
      durationMs: 0,
      error: "The webhook URL can not be read (AUTH_SECRET changed?). Enter it again.",
    });
  }
  return postJson(url, body, { "User-Agent": USER_AGENT });
}

async function attempt(db: PrismaClient, row: PendingRow): Promise<void> {
  const target = await db.chatWebhook.findUnique({ where: { id: row.chatWebhookId }, select: { urlEnc: true, active: true } });
  if (!target) return;
  const max = maxAttemptsFor(row.event);
  if (row.attempts >= max || row.payload === null) {
    await finish(db, row, row.attempts, { ok: false, status: null, durationMs: 0, error: row.error ?? "Interrupted." });
    return;
  }
  if (!target.active && row.event !== CHAT_TEST_EVENT) {
    await finish(db, row, row.attempts, { ok: false, status: null, durationMs: 0, error: row.error ?? "Not sent." });
    return;
  }
  const tries = row.attempts + 1;
  const claimed = await db.chatDelivery.updateMany({
    where: { id: row.id, status: "pending", attempts: row.attempts, nextAttemptAt: row.nextAttemptAt },
    data: { attempts: tries, nextAttemptAt: new Date(Date.now() + LEASE_MS) },
  });
  if (claimed.count !== 1) return;

  const result = await sendChat(target.urlEnc, row.payload);
  if (result.ok || isHopeless(result.status) || tries >= max) {
    await finish(db, row, tries, result);
    return;
  }
  const wait = BACKOFF_MS[tries - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1];
  await db.chatDelivery.updateMany({
    where: { id: row.id, status: "pending", attempts: tries },
    data: { statusCode: result.status, durationMs: result.durationMs, error: result.error, nextAttemptAt: new Date(Date.now() + wait) },
  });
  setTimeout(() => kickChatQueue(db), wait + 50).unref?.();
}

async function finish(db: PrismaClient, row: { id: string; chatWebhookId: string }, attempts: number, r: AttemptResult): Promise<void> {
  try {
    const done = await db.chatDelivery.updateMany({
      where: { id: row.id, status: "pending" },
      data: {
        status: r.ok ? "success" : "failed",
        success: r.ok,
        statusCode: r.status,
        durationMs: r.durationMs,
        error: r.error,
        attempts,
        payload: null,
        nextAttemptAt: null,
      },
    });
    if (done.count !== 1) return;
    if (attempts > 0) {
      const target = await db.chatWebhook.update({
        where: { id: row.chatWebhookId },
        data: { lastStatus: r.status ?? 0, lastDeliveredAt: new Date(), failureCount: r.ok ? 0 : { increment: 1 } },
        select: { failureCount: true, active: true },
      });
      if (target.active && target.failureCount >= CHAT_FAILURE_LIMIT) {
        await db.chatWebhook.update({ where: { id: row.chatWebhookId }, data: { active: false } });
        console.warn(`[chat] ${row.chatWebhookId} switched off after ${target.failureCount} failed deliveries`);
      }
    }
    const old = await db.chatDelivery.findMany({
      where: { chatWebhookId: row.chatWebhookId, status: { not: "pending" } },
      orderBy: { createdAt: "desc" },
      skip: CHAT_HISTORY,
      select: { id: true },
    });
    if (old.length) await db.chatDelivery.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
  } catch {
    // The destination was deleted while the delivery ran.
  }
}

/**
 * The "Send test" button: one message, sent right away and awaited (once,
 * without retries) so the result can be shown.
 */
export async function sendChatTest(chatWebhookId: string, db: PrismaClient = prisma): Promise<AttemptResult> {
  const target = await db.chatWebhook.findUniqueOrThrow({
    where: { id: chatWebhookId },
    select: { id: true, provider: true, urlEnc: true, locale: true, board: { select: { id: true, name: true } } },
  });
  const locale = localeOf(target.locale);
  const provider = isChatProvider(target.provider) ? target.provider : "slack";
  const message: ChatMessage = {
    headline: fill(t("chatMsg_test", locale), { board: target.board.name }),
    card: null,
    board: { name: target.board.name, url: boardLink(target.board.id) },
    column: null,
    quote: null,
    labels: labels(locale),
    at: new Date(),
  };
  const body = JSON.stringify(chatPayload(provider, message));
  const row = await db.chatDelivery
    .create({
      data: { chatWebhookId, event: CHAT_TEST_EVENT, payload: body, attempts: 1, nextAttemptAt: new Date(Date.now() + LEASE_MS) },
      select: { id: true, chatWebhookId: true },
    })
    .catch(() => null);
  if (!row) return { ok: false, status: null, durationMs: 0, error: "Chat notification no longer exists." };
  const result = await sendChat(target.urlEnc, body);
  await finish(db, row, 1, result);
  return result;
}
