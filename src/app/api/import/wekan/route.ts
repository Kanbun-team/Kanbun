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
import { mapWekanBoard, MAX_WEKAN_CARDS, parseWekanFile, WekanFormatError, type WekanUser } from "@/lib/transfer/wekan";
import { audit } from "@/server/audit";
import { maxAttachmentBytes } from "@/server/attachment-storage";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import { IMPORT_TX, writeBoard } from "@/server/transfer/import";
import { storeImportedFiles } from "@/server/transfer/import-files";
import { fail, maxImportBytes, readTextLimited, sameOrigin, statusOf } from "@/server/transfer/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// WeKan import (docs/IMPORT_WEKAN.md): POST /api/import/wekan with WeKan's
// board JSON export as the raw body.
//
//   ?preview=1     parse and map only; returns the counts, writes nothing
//   ?boardId=<id>  add to that existing board (owners and admins of it)
//                  instead of creating a new board (anyone but guests)
//
// Like the Jira import, the browser previews first and then sends the same
// file again; both count towards a per-user rate limit.

const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 15 * 60 * 1000;

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return fail("forbidden", 403);
  const user = (await auth())?.user;
  if (!user?.id) return fail("unauthorized", 401);
  const preview = req.nextUrl.searchParams.get("preview") === "1";
  const boardId = req.nextUrl.searchParams.get("boardId") || null;

  if (boardId) {
    try {
      const access = await loadBoardAccess(boardId, "edit");
      if (!canManageBoard(access)) return fail("forbidden", 403);
    } catch (err) {
      const code = err instanceof ActionError ? err.code : "unknown";
      return fail(code, statusOf(code));
    }
  } else if (!can.useInstance(user.role)) {
    return fail("forbidden", 403);
  }

  const limit = await getLimiter().hit(`import-wekan:${user.id}`, RATE_LIMIT, RATE_WINDOW_MS);
  if (!limit.allowed) {
    return Response.json(
      { ok: false, error: "rateLimited" },
      { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000))) } }
    );
  }

  const max = maxImportBytes();
  const text = await readTextLimited(req, max);
  if (text === null) return fail("tooLarge", 413, { maxMb: Math.round(max / 1024 / 1024) });
  if (!text.trim()) return fail("empty", 400);

  let file;
  try {
    file = parseWekanFile(text);
  } catch (err) {
    if (err instanceof WekanFormatError) return fail(err.code, 400, { issues: err.issues, max: MAX_WEKAN_CARDS });
    throw err;
  }

  // People: by username, since WeKan's export has no email addresses.
  const users = await prisma.user.findMany({ select: { id: true, username: true, role: true, deactivatedAt: true } });
  const byUsername = new Map(users.map((u) => [u.username.toLowerCase(), u]));
  const match = (w: WekanUser) => {
    const username = w.username?.trim().toLowerCase();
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
  const mapped = mapWekanBoard(file, {
    assignable: (w) => {
      const u = match(w);
      if (!u || u.deactivatedAt) return undefined;
      // Into a board: only its current members. A new board: anyone but
      // guests (who would otherwise be let onto the new board).
      if (boardMembers) return boardMembers.has(u.id) ? u.username : undefined;
      return can.isGuest(u.role) ? undefined : u.username;
    },
    author: (w) => match(w)?.username,
    importer: user.username,
    existingFieldNames,
    fieldRoom: Math.max(0, MAX_FIELDS_PER_BOARD - existingFieldNames.size),
    maxFileBytes: maxFile,
    text: {
      fallbackName: t("wekanDefaultBoardName", locale),
      swimlaneTag: t("wekanSwimlaneTag", locale),
      spentNote: t("wekanSpentNote", locale),
      filesLeftOut: t("importFilesLeftOut", locale).replace("{mb}", String(maxFileMb)),
    },
  });
  const parsed = exportBoardSchema.safeParse(mapped.board);
  if (!parsed.success) {
    return fail("notWekan", 400, { issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`) });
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
      fields: board.fields.map((f) => ({ name: f.name, type: f.type, exists: existingFieldNames.has(f.name.toLowerCase()) })),
      skippedFields: mapped.skippedFields,
      members: boardId ? 0 : mapped.stats.members,
      archived: mapped.stats.archived,
      files: mapped.stats.files,
      filesTooLarge: mapped.stats.filesTooLarge,
      filesMissing: mapped.stats.filesMissing,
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
    console.error("[import wekan]", err);
    return fail("unknown", 500);
  }
  // Files after the board exists (they cannot be part of its transaction).
  const stored = await storeImportedFiles({
    boardId: result.boardId,
    cardIds: result.cardIds,
    uploaderId: user.id,
    files: mapped.files.map((f) => ({ cardId: f.cardId, fileName: f.fileName, read: () => Buffer.from(f.base64, "base64") })),
  });
  const filesSkipped = stored.failed + mapped.stats.filesTooLarge + mapped.stats.filesMissing;

  await audit({
    action: "import.wekan",
    actor: { id: user.id, name: user.username },
    target: { type: "board", id: result.boardId, name: boardName ?? board.name },
    details: {
      into: !!boardId,
      cards: result.stats.cards,
      columns: result.stats.columns,
      comments: result.stats.comments,
      fields: board.fields.length,
      archived: mapped.stats.archived,
      files: stored.stored,
      filesSkipped,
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
    filesSkipped,
    unmatchedUsers: mapped.unmatchedUsers,
  });
}
