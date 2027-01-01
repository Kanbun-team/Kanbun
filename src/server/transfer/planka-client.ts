import { decryptFor, encryptFor } from "@/lib/secret-box";
import type { PlankaBundle } from "@/lib/transfer/planka";
import { requestBytes, requestJson, type JsonResult } from "@/server/outbound-http";
import { maxImportBytes } from "./http";

// Reads boards from a PLANKA v2 instance (docs/IMPORT_PLANKA.md). Every
// request goes through requestJson: the SSRF guard of webhooks, a timeout,
// no redirects, a size limit.
//
// The access is never stored. After signing in, the PLANKA token (or the API
// key) is sealed with AES-256-GCM into a "pass" that the browser keeps in
// memory and sends back with the next step; it names the Kanbun user and
// expires after 30 minutes. A token Kanbun signed in for is deleted in
// PLANKA once the import is done or cancelled.

const PASS_PURPOSE = "planka-import-pass-v1";
const PASS_TTL_MS = 30 * 60 * 1000;
const COMMENT_PAGE = 50;
/** Comment pages read per card at most (2,500 comments). */
const MAX_COMMENT_PAGES = 50;
const COMMENT_CONCURRENCY = 4;
export const MAX_PLANKA_CARDS = 5000;

export type PlankaErrorCode =
  | "plankaUrl"
  | "plankaBlocked"
  | "plankaUnreachable"
  | "notPlanka"
  | "plankaV1"
  | "plankaLogin"
  | "plankaSso"
  | "plankaTerms"
  | "plankaRateLimited"
  | "plankaTotp"
  | "plankaPass"
  | "plankaDenied"
  | "plankaBoardMissing"
  | "plankaTooLarge"
  | "plankaTooManyCards"
  | "plankaFailed";

export class PlankaError extends Error {
  constructor(public readonly code: PlankaErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "PlankaError";
  }
}

export interface PlankaAccess {
  base: string;
  kind: "token" | "apiKey";
  secret: string;
}

interface PassPayload extends PlankaAccess {
  user: string;
  exp: number;
}
interface PendingPayload {
  base: string;
  pending: string;
  user: string;
  exp: number;
}

export function sealPass(access: PlankaAccess, userId: string, now = Date.now()): string {
  return encryptFor(PASS_PURPOSE, JSON.stringify({ ...access, user: userId, exp: now + PASS_TTL_MS } satisfies PassPayload));
}
export function sealPending(base: string, pending: string, userId: string, now = Date.now()): string {
  // Same key; the shape tells them apart. PLANKA's pending token lasts 10 minutes.
  return encryptFor(PASS_PURPOSE, JSON.stringify({ base, pending, user: userId, exp: now + 10 * 60 * 1000 } satisfies PendingPayload));
}

function open(sealed: unknown, userId: string, now: number): Record<string, unknown> {
  if (typeof sealed !== "string" || sealed.length > 8192) throw new PlankaError("plankaPass");
  const plain = decryptFor(PASS_PURPOSE, sealed);
  if (!plain) throw new PlankaError("plankaPass");
  const value = JSON.parse(plain) as Record<string, unknown>;
  if (value.user !== userId || typeof value.exp !== "number" || value.exp < now) throw new PlankaError("plankaPass");
  return value;
}
export function openPass(sealed: unknown, userId: string, now = Date.now()): PlankaAccess {
  const v = open(sealed, userId, now);
  if (typeof v.base !== "string" || typeof v.secret !== "string" || (v.kind !== "token" && v.kind !== "apiKey")) {
    throw new PlankaError("plankaPass");
  }
  return { base: v.base, kind: v.kind, secret: v.secret };
}
export function openPending(sealed: unknown, userId: string, now = Date.now()): { base: string; pending: string } {
  const v = open(sealed, userId, now);
  if (typeof v.base !== "string" || typeof v.pending !== "string") throw new PlankaError("plankaPass");
  return { base: v.base, pending: v.pending };
}

/**
 * The instance's base URL from what the user pasted: any page of PLANKA
 * (a board link included) or the address of a sub-path install.
 */
export function plankaBase(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 2000) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  let path = url.pathname;
  const cut = path.search(/\/(boards|cards|projects|login|api|settings)(\/|$)/);
  if (cut >= 0) path = path.slice(0, cut);
  return `${url.origin}${path.replace(/\/+$/, "")}`;
}

function failFrom(res: JsonResult): never {
  if (res.code === "blocked") throw new PlankaError("plankaBlocked");
  if (res.code === "url") throw new PlankaError("plankaUrl");
  if (res.code === "tooLarge") throw new PlankaError("plankaTooLarge");
  if (res.status === null) throw new PlankaError("plankaUnreachable", res.error ?? undefined);
  if (res.status === 401) throw new PlankaError("plankaPass");
  if (res.status === 403) throw new PlankaError("plankaDenied");
  throw new PlankaError("plankaFailed", res.error ?? `HTTP ${res.status}`);
}

const headers = (access: PlankaAccess): Record<string, string> =>
  access.kind === "apiKey" ? { "X-API-Key": access.secret } : { Authorization: `Bearer ${access.secret}` };

async function call(base: string, path: string, init: Parameters<typeof requestJson>[1]): Promise<JsonResult> {
  return requestJson(`${base}/api${path}`, init);
}

/** Checks that `base` is a PLANKA 2.x instance; returns its version. */
export async function detectPlanka(base: string): Promise<string> {
  const res = await call(base, "/bootstrap", { maxBytes: 256 * 1024 });
  if (res.code === "blocked" || res.code === "url" || res.status === null) failFrom(res);
  const version = (res.json as { item?: { version?: unknown } } | null)?.item?.version;
  if (res.status !== 200 || typeof version !== "string") {
    // PLANKA 1.x has no /api/bootstrap; its catch-all answers with the web app.
    const config = await call(base, "/config", { maxBytes: 256 * 1024 });
    if (config.status === 200 && (config.json as { item?: unknown } | null)?.item) throw new PlankaError("plankaV1");
    throw new PlankaError("notPlanka");
  }
  const major = Number(version.split(".")[0]);
  if (major < 2) throw new PlankaError("plankaV1");
  return version;
}

type SignIn = { access: PlankaAccess } | { pending: string };

async function signInResult(base: string, res: JsonResult): Promise<SignIn> {
  const body = (res.json ?? {}) as { item?: unknown; step?: unknown; pendingToken?: unknown; message?: unknown };
  if (res.status === 200 && typeof body.item === "string") return { access: { base, kind: "token", secret: body.item } };
  if (res.status === 401) throw new PlankaError("plankaLogin");
  if (res.status === 409) throw new PlankaError("plankaRateLimited");
  if (res.status === 403) {
    if (body.step === "verify-totp" && typeof body.pendingToken === "string") return { pending: body.pendingToken };
    if (body.step === "accept-terms") {
      // Accepting PLANKA's terms is the person's own step, in PLANKA.
      if (typeof body.pendingToken === "string") await revokePending(base, body.pendingToken);
      throw new PlankaError("plankaTerms");
    }
    if (typeof body.message === "string" && /single sign-on/i.test(body.message)) throw new PlankaError("plankaSso");
    throw new PlankaError("plankaDenied");
  }
  if (res.status === 400 || res.status === 422) throw new PlankaError("plankaLogin");
  failFrom(res);
}

export async function signIn(base: string, emailOrUsername: string, password: string): Promise<SignIn> {
  const res = await call(base, "/access-tokens", { method: "POST", body: { emailOrUsername, password }, maxBytes: 64 * 1024 });
  return signInResult(base, res);
}

export async function verifyTotp(base: string, pending: string, code: string): Promise<SignIn> {
  const res = await call(base, "/access-tokens/verify-totp", { method: "POST", body: { pendingToken: pending, code }, maxBytes: 64 * 1024 });
  if (res.status === 401 || res.status === 400 || res.status === 422) throw new PlankaError("plankaTotp");
  return signInResult(base, res);
}

async function revokePending(base: string, pending: string) {
  await call(base, "/access-tokens/revoke-pending-token", { method: "POST", body: { pendingToken: pending }, maxBytes: 64 * 1024 });
}

/** Deletes a token Kanbun signed in for. API keys are the admin's and stay. */
export async function signOut(access: PlankaAccess): Promise<void> {
  if (access.kind !== "token") return;
  await call(access.base, "/access-tokens/me", { method: "DELETE", headers: headers(access), maxBytes: 64 * 1024 });
}

export interface PlankaBoardEntry {
  id: string;
  name: string;
  project: string;
}

interface ProjectsAnswer {
  items?: { id: string | number; name?: string }[];
  included?: {
    boards?: { id: string | number; name?: string; projectId?: string | number; position?: number }[];
    baseCustomFieldGroups?: { id: string | number; projectId?: string | number; name?: string | null }[];
    customFields?: unknown[];
  };
}

async function projects(access: PlankaAccess): Promise<ProjectsAnswer> {
  const res = await call(access.base, "/projects", { headers: headers(access), maxBytes: maxImportBytes() });
  if (res.status !== 200 || !res.json || typeof res.json !== "object") failFrom(res);
  return res.json as ProjectsAnswer;
}

/** The boards the PLANKA user can read, by project. */
export async function listBoards(access: PlankaAccess): Promise<PlankaBoardEntry[]> {
  const answer = await projects(access);
  const projectName = new Map((answer.items ?? []).map((p) => [String(p.id), p.name ?? ""]));
  const order = new Map((answer.items ?? []).map((p, i) => [String(p.id), i]));
  return (answer.included?.boards ?? [])
    .map((b) => ({ id: String(b.id), name: b.name ?? "", project: projectName.get(String(b.projectId)) ?? "", pos: b.position ?? 0, p: order.get(String(b.projectId)) ?? 0 }))
    .sort((a, b) => a.p - b.p || a.pos - b.pos)
    .map(({ id, name, project }) => ({ id, name, project }));
}

/** Runs `fn` over `items`, `limit` at a time. */
async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    })
  );
}

/** Everything mapPlankaBoard needs for one board. */
export async function fetchBoard(access: PlankaAccess, boardId: string): Promise<PlankaBundle> {
  if (!/^\d{1,30}$/.test(boardId)) throw new PlankaError("plankaBoardMissing");
  const res = await call(access.base, `/boards/${boardId}`, { headers: headers(access), maxBytes: maxImportBytes(), timeoutMs: 30_000 });
  if (res.status === 404) throw new PlankaError("plankaBoardMissing");
  if (res.status !== 200 || !res.json || typeof res.json !== "object") failFrom(res);
  const board = res.json as {
    item?: { projectId?: string | number };
    included?: { cards?: { id: string | number; commentsTotal?: number }[]; customFieldGroups?: { baseCustomFieldGroupId?: unknown }[] };
  };
  const cards = board.included?.cards ?? [];
  if (cards.length > MAX_PLANKA_CARDS) throw new PlankaError("plankaTooManyCards");

  // Groups made from a project's base group take its name and fields.
  let baseGroups: PlankaBundle["baseGroups"] = [];
  let baseFields: unknown[] = [];
  if ((board.included?.customFieldGroups ?? []).some((g) => g.baseCustomFieldGroupId)) {
    const answer = await projects(access);
    const projectId = String(board.item?.projectId ?? "");
    const groups = (answer.included?.baseCustomFieldGroups ?? []).filter((g) => String(g.projectId) === projectId);
    baseGroups = groups.map((g) => ({ id: String(g.id), name: g.name ?? null }));
    const ids = new Set(baseGroups.map((g) => g.id));
    baseFields = (answer.included?.customFields ?? []).filter((f) =>
      ids.has(String((f as { baseCustomFieldGroupId?: unknown }).baseCustomFieldGroupId))
    );
  }

  const comments: PlankaBundle["comments"] = [];
  const commentUsers: unknown[] = [];
  let budget = maxImportBytes();
  await pool(
    cards.filter((c) => (c.commentsTotal ?? 1) > 0),
    COMMENT_CONCURRENCY,
    async (card) => {
      let before: string | null = null;
      for (let page = 0; page < MAX_COMMENT_PAGES; page++) {
        const q: string = before ? `?beforeId=${encodeURIComponent(before)}` : "";
        const r = await call(access.base, `/cards/${encodeURIComponent(String(card.id))}/comments${q}`, { headers: headers(access), maxBytes: budget });
        if (r.status !== 200 || !r.json || typeof r.json !== "object") failFrom(r);
        budget -= JSON.stringify(r.json).length;
        if (budget <= 0) throw new PlankaError("plankaTooLarge");
        const answer = r.json as { items?: { id: string | number; userId?: unknown; text?: unknown; createdAt?: unknown }[]; included?: { users?: unknown[] } };
        const items = answer.items ?? [];
        for (const c of items) {
          if (typeof c.text !== "string") continue;
          comments.push({
            cardId: String(card.id),
            userId: c.userId == null ? null : String(c.userId),
            text: c.text,
            createdAt: typeof c.createdAt === "string" ? c.createdAt : null,
          });
        }
        commentUsers.push(...(answer.included?.users ?? []));
        if (items.length < COMMENT_PAGE) break;
        before = String(items[items.length - 1].id);
      }
    }
  );
  return { board: res.json, baseGroups, baseFields, comments, commentUsers };
}

/**
 * Downloads one file attachment. PLANKA serves files outside /api and reads
 * the access token from its `accessToken` cookie there (API keys from the
 * same header as the API). Throws PlankaError; a file over `maxBytes`
 * throws "plankaTooLarge".
 */
export async function downloadAttachment(access: PlankaAccess, attachmentId: string, urlName: string, maxBytes: number): Promise<Buffer> {
  if (!/^\d{1,30}$/.test(attachmentId) || !urlName || urlName.includes("/")) throw new PlankaError("plankaFailed", "bad attachment");
  const auth: Record<string, string> = access.kind === "apiKey" ? { "X-API-Key": access.secret } : { Cookie: `accessToken=${access.secret}` };
  const res = await requestBytes(`${access.base}/attachments/${attachmentId}/download/${urlName}`, { headers: auth, maxBytes, timeoutMs: 60_000 });
  if (res.bytes) return res.bytes;
  if (res.code === "tooLarge") throw new PlankaError("plankaTooLarge");
  if (res.code === "blocked") throw new PlankaError("plankaBlocked");
  if (res.status === null) throw new PlankaError("plankaUnreachable", res.error ?? undefined);
  if (res.status === 401) throw new PlankaError("plankaPass");
  throw new PlankaError("plankaFailed", res.error ?? `HTTP ${res.status}`);
}
