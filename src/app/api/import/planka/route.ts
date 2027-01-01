import { revalidatePath } from "next/cache";
import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { ActionError } from "@/lib/action-result";
import { prisma } from "@/lib/db-local";
import { getLocale } from "@/lib/get-locale";
import { t } from "@/lib/i18n";
import { getLimiter } from "@/lib/limiter";
import { can } from "@/lib/permissions";
import { publishBoard, publishBoardList } from "@/lib/realtime";
import { MAX_FIELDS_PER_BOARD } from "@/lib/custom-fields";
import { exportBoardSchema } from "@/lib/transfer/format";
import { mapPlankaBoard, PlankaFormatError, type PlankaUser } from "@/lib/transfer/planka";
import { audit } from "@/server/audit";
import { maxAttachmentBytes } from "@/server/attachment-storage";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import { IMPORT_TX, writeBoard } from "@/server/transfer/import";
import { storeImportedFiles } from "@/server/transfer/import-files";
import { fail, readTextLimited, sameOrigin, statusOf } from "@/server/transfer/http";
import {
  detectPlanka,
  downloadAttachment,
  fetchBoard,
  listBoards,
  openPass,
  openPending,
  PlankaError,
  plankaBase,
  sealPass,
  sealPending,
  signIn,
  signOut,
  verifyTotp,
  type PlankaAccess,
} from "@/server/transfer/planka-client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// PLANKA import (docs/IMPORT_PLANKA.md): POST /api/import/planka with JSON.
//
//   {"action":"connect","url":…,"login":…,"password":…}  or  {…,"apiKey":…}
//        signs in to PLANKA; answers with the boards and a sealed "pass",
//        or {"step":"totp","pending":…} when PLANKA asks for a code
//   {"action":"totp","pending":…,"code":…}
//   {"action":"preview","pass":…,"board":<PLANKA board id>,"boardId"?:…}
//        reads the board and returns the counts, writes nothing
//   {"action":"import", same as preview}
//        writes the board, downloads its files onto the cards, then signs
//        out of PLANKA
//   {"action":"cancel","pass":…}   signs out of PLANKA
//
// Nothing about the PLANKA access is stored: the pass is sealed with the
// app secret, names the Kanbun user and expires after 30 minutes.

const LOGIN_LIMIT = 10;
const READ_LIMIT = 30;
const WINDOW_MS = 15 * 60 * 1000;

async function limited(key: string, max: number) {
  const limit = await getLimiter().hit(key, max, WINDOW_MS);
  if (limit.allowed) return null;
  return Response.json(
    { ok: false, error: "rateLimited" },
    { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000))) } }
  );
}

const str = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : null);

function plankaFail(err: unknown) {
  if (err instanceof PlankaError) {
    const status = err.code === "plankaPass" ? 401 : err.code === "plankaRateLimited" ? 429 : 400;
    return fail(err.code, status);
  }
  if (err instanceof PlankaFormatError) return fail("notPlanka", 400, { issues: err.issues });
  console.error("[import planka]", err);
  return fail("unknown", 500);
}

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return fail("forbidden", 403);
  const user = (await auth())?.user;
  if (!user?.id) return fail("unauthorized", 401);
  // Like the import page: guests do not import.
  if (!can.useInstance(user.role)) return fail("forbidden", 403);

  const raw = await readTextLimited(req, 64 * 1024);
  if (raw === null) return fail("tooLarge", 413);
  let body: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(raw || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
    body = value as Record<string, unknown>;
  } catch {
    return fail("invalid", 400);
  }

  try {
    switch (body.action) {
      case "connect":
      case "totp": {
        const block = await limited(`import-planka-login:${user.id}`, LOGIN_LIMIT);
        if (block) return block;
        let base: string;
        let result;
        let version: string | null = null;
        if (body.action === "connect") {
          const parsed = plankaBase(body.url);
          if (!parsed) return fail("plankaUrl", 400);
          base = parsed;
          version = await detectPlanka(base);
          const apiKey = str(body.apiKey, 512)?.trim();
          if (apiKey) result = { access: { base, kind: "apiKey", secret: apiKey } satisfies PlankaAccess };
          else {
            const login = str(body.login, 256)?.trim();
            const password = str(body.password, 256);
            if (!login || !password) return fail("plankaLogin", 400);
            result = await signIn(base, login, password);
          }
        } else {
          const pending = openPending(body.pending, user.id);
          base = pending.base;
          const code = str(body.code, 16)?.replace(/\s/g, "");
          if (!code) return fail("plankaTotp", 400);
          result = await verifyTotp(base, pending.pending, code);
        }
        if ("pending" in result) {
          return Response.json({ ok: true, step: "totp", pending: sealPending(base, result.pending, user.id), version });
        }
        const boards = await listBoards(result.access);
        return Response.json({ ok: true, pass: sealPass(result.access, user.id), boards, version });
      }
      case "cancel": {
        const access = openPass(body.pass, user.id);
        await signOut(access);
        return Response.json({ ok: true });
      }
      case "preview":
      case "import":
        break;
      default:
        return fail("invalid", 400);
    }
  } catch (err) {
    return plankaFail(err);
  }

  // Preview and import.
  const preview = body.action === "preview";
  const boardId = str(body.boardId, 64) || null;
  const plankaBoardId = str(body.board, 32);
  if (!plankaBoardId) return fail("plankaBoardMissing", 400);
  if (boardId) {
    try {
      const access = await loadBoardAccess(boardId, "edit");
      if (!canManageBoard(access)) return fail("forbidden", 403);
    } catch (err) {
      const code = err instanceof ActionError ? err.code : "unknown";
      return fail(code, statusOf(code));
    }
  }
  const block = await limited(`import-planka:${user.id}`, READ_LIMIT);
  if (block) return block;

  let access: PlankaAccess;
  let bundle;
  try {
    access = openPass(body.pass, user.id);
    bundle = await fetchBoard(access, plankaBoardId);
  } catch (err) {
    return plankaFail(err);
  }

  // People: by email when PLANKA shows it (to admins), else by username.
  // Ambiguous emails (two accounts) match nobody.
  const users = await prisma.user.findMany({
    select: { id: true, username: true, email: true, role: true, deactivatedAt: true },
  });
  const byEmail = new Map<string, (typeof users)[number] | null>();
  const byUsername = new Map<string, (typeof users)[number]>();
  for (const u of users) {
    byUsername.set(u.username.toLowerCase(), u);
    if (!u.email) continue;
    const key = u.email.trim().toLowerCase();
    byEmail.set(key, byEmail.has(key) ? null : u);
  }
  const match = (p: PlankaUser) => {
    const email = p.email?.trim().toLowerCase();
    if (email) return byEmail.get(email) ?? undefined;
    const username = p.username?.trim().toLowerCase();
    return username ? byUsername.get(username) : undefined;
  };

  let boardMembers: Set<string> | null = null;
  let boardName: string | null = null;
  const existingColumns = new Set<string>();
  const existingFieldNames = new Set<string>();
  if (boardId) {
    const board = await prisma.board.findUnique({
      where: { id: boardId },
      select: {
        name: true,
        columns: { select: { name: true } },
        customFields: { select: { name: true } },
        members: { where: { role: { not: "observer" } }, select: { userId: true } },
      },
    });
    if (!board) return fail("notFound", 404);
    boardName = board.name;
    boardMembers = new Set(board.members.map((m) => m.userId));
    for (const c of board.columns) existingColumns.add(c.name.toLowerCase());
    for (const f of board.customFields) existingFieldNames.add(f.name.trim().toLowerCase());
  }

  const locale = await getLocale();
  const maxFile = maxAttachmentBytes();
  const maxFileMb = Math.round(maxFile / 1024 / 1024);
  let mapped;
  try {
    mapped = mapPlankaBoard(bundle, {
      assignable: (p) => {
        const u = match(p);
        if (!u || u.deactivatedAt) return undefined;
        // Into a board: only its current members. A new board: anyone but
        // guests (who would otherwise be let onto the new board).
        if (boardMembers) return boardMembers.has(u.id) ? u.username : undefined;
        return can.isGuest(u.role) ? undefined : u.username;
      },
      author: (p) => match(p)?.username,
      importer: user.username,
      existingFieldNames,
      fieldRoom: Math.max(0, MAX_FIELDS_PER_BOARD - existingFieldNames.size),
      maxFileBytes: maxFile,
      text: {
        linksHeading: t("plankaCardLinks", locale),
        stopwatchNote: t("plankaStopwatchNote", locale),
        fallbackName: t("plankaDefaultBoardName", locale),
        filesLeftOut: t("importFilesLeftOut", locale).replace("{mb}", String(maxFileMb)),
      },
    });
  } catch (err) {
    return plankaFail(err);
  }
  const parsed = exportBoardSchema.safeParse(mapped.board);
  if (!parsed.success) {
    return fail("notPlanka", 400, { issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`) });
  }
  const board = parsed.data;

  if (preview) {
    const columns = board.columns.map((c) => ({ name: c.name, cards: c.cards.length, exists: existingColumns.has(c.name.toLowerCase()) }));
    return Response.json({
      ok: true,
      preview: true,
      name: boardName ?? board.name,
      stats: {
        columns: columns.filter((c) => !c.exists).length,
        cards: mapped.stats.cards,
        comments: mapped.stats.comments,
        checklistItems: mapped.stats.checklistItems,
        tags: mapped.stats.tags,
      },
      columns,
      fields: board.fields.map((f) => ({ name: f.name, exists: existingFieldNames.has(f.name.toLowerCase()) })),
      skippedFields: mapped.skippedFields,
      members: boardId ? 0 : mapped.stats.members,
      files: mapped.stats.files,
      filesTooLarge: mapped.stats.filesTooLarge,
      maxFileMb,
      unmatchedUsers: mapped.unmatchedUsers,
    });
  }

  const originallyBy = (name: string, date: string) =>
    t("importOriginallyBy", locale).replace("{name}", name).replace("{date}", date);
  let result;
  try {
    result = await prisma.$transaction(
      (tx) => writeBoard(tx, board, { id: user.id, username: user.username }, { originallyBy, intoBoardId: boardId ?? undefined }),
      IMPORT_TX
    );
  } catch (err) {
    console.error("[import planka]", err);
    return fail("unknown", 500);
  }
  // Files, one at a time, after the board exists (they cannot be part of its
  // transaction). A file that fails to download is counted, not fatal.
  const stored = await storeImportedFiles({
    boardId: result.boardId,
    cardIds: result.cardIds,
    uploaderId: user.id,
    files: mapped.files.map((f) => ({
      cardId: f.cardId,
      fileName: f.fileName,
      read: () => downloadAttachment(access, f.attachmentId, f.urlName, maxFile),
    })),
  });
  // The token Kanbun signed in for is not needed any more.
  await signOut(access).catch(() => {});

  await audit({
    action: "import.planka",
    actor: { id: user.id, name: user.username },
    target: { type: "board", id: result.boardId, name: boardName ?? board.name },
    details: {
      host: new URL(access.base).host,
      access: access.kind,
      into: !!boardId,
      cards: result.stats.cards,
      columns: result.stats.columns,
      comments: result.stats.comments,
      fields: board.fields.length,
      files: stored.stored,
      filesSkipped: stored.failed + mapped.stats.filesTooLarge,
      unmatchedUsers: mapped.unmatchedUsers.length,
    },
  });
  revalidatePath("/tasks");
  if (boardId) {
    revalidatePath(`/tasks/${boardId}`);
    publishBoard(boardId);
  } else publishBoardList();

  return Response.json({
    ok: true,
    board: { id: result.boardId, name: boardName ?? board.name },
    stats: {
      columns: result.stats.columns,
      cards: result.stats.cards,
      comments: result.stats.comments,
      checklistItems: result.stats.checklistItems,
      tags: result.stats.tags,
    },
    files: stored.stored,
    filesSkipped: stored.failed + mapped.stats.filesTooLarge,
    unmatchedUsers: mapped.unmatchedUsers,
  });
}
