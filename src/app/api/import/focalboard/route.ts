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
import {
  focalboardBoards,
  FocalboardFormatError,
  mapFocalboardBoard,
  MAX_FOCALBOARD_CARDS,
  readFocalboardLines,
  type FocalboardArchive,
} from "@/lib/transfer/focalboard";
import { audit } from "@/server/audit";
import { maxAttachmentBytes } from "@/server/attachment-storage";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import { IMPORT_TX, writeBoard } from "@/server/transfer/import";
import { storeImportedFiles } from "@/server/transfer/import-files";
import { fail, maxImportBytes, readBytesLimited, sameOrigin, statusOf } from "@/server/transfer/http";
import { looksLikeZip, readZip, ZipError, type ZipEntry } from "@/server/transfer/zip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Focalboard import (docs/IMPORT_FOCALBOARD.md): POST /api/import/focalboard
// with a `.boardarchive` file as the raw body.
//
//   ?preview=1     parse and map only; returns the counts, writes nothing
//   ?board=<id>    which board of the archive (default: the first)
//   ?boardId=<id>  add to that existing Kanbun board (owners and admins of
//                  it) instead of creating a new board (anyone but guests)
//
// Like the WeKan import, the browser previews first and then sends the same
// file again; both count towards a per-user rate limit. Images and files of
// the archive are stored as attachments after the board is written.

const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 15 * 60 * 1000;
/** An archive may expand to this many times the upload limit (JSON lines compress well). */
const EXPANSION = 5;
const MAX_ENTRIES = 20_000;
const ARCHIVE_VERSION = 2;

const baseName = (name: string) => name.split("/").pop() ?? name;
const dirName = (name: string) => (name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "");

/** Reads an archive (or a version 1 JSON lines file). Throws FocalboardFormatError or ZipError. */
function readArchive(bytes: Buffer, max: number): { archive: FocalboardArchive; entries: ZipEntry[] } {
  if (!looksLikeZip(bytes)) {
    const text = bytes.toString("utf8");
    if (!text.trimStart().startsWith('{"version":1')) throw new FocalboardFormatError("notFocalboard");
    return { archive: readFocalboardLines(text), entries: [] };
  }
  const entries = readZip(bytes, { maxEntries: MAX_ENTRIES, maxTotalBytes: max * EXPANSION });
  const archive: FocalboardArchive = { boards: [], blocks: [] };
  for (const entry of entries) {
    const name = baseName(entry.name);
    if (name === "version.json") {
      let version: unknown;
      try {
        version = (JSON.parse(entry.read().toString("utf8")) as { version?: unknown }).version;
      } catch {
        throw new FocalboardFormatError("notFocalboard", ["version.json: not JSON"]);
      }
      if (version !== ARCHIVE_VERSION) throw new FocalboardFormatError("notFocalboard", [`archive version ${String(version)}`]);
    } else if (name === "board.jsonl") {
      readFocalboardLines(entry.read().toString("utf8"), archive);
    }
  }
  return { archive, entries };
}

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return fail("forbidden", 403);
  const user = (await auth())?.user;
  if (!user?.id) return fail("unauthorized", 401);
  const preview = req.nextUrl.searchParams.get("preview") === "1";
  const boardId = req.nextUrl.searchParams.get("boardId") || null;
  const sourceId = req.nextUrl.searchParams.get("board") || null;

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

  const limit = await getLimiter().hit(`import-focalboard:${user.id}`, RATE_LIMIT, RATE_WINDOW_MS);
  if (!limit.allowed) {
    return Response.json(
      { ok: false, error: "rateLimited" },
      { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000))) } }
    );
  }

  const max = maxImportBytes();
  const bytes = await readBytesLimited(req, max);
  if (bytes === null) return fail("tooLarge", 413, { maxMb: Math.round(max / 1024 / 1024) });
  if (bytes.length === 0) return fail("empty", 400);

  let archive: FocalboardArchive;
  let entries: ZipEntry[];
  try {
    ({ archive, entries } = readArchive(bytes, max));
  } catch (err) {
    if (err instanceof FocalboardFormatError) {
      const code = err.code === "tooManyCards" ? "focalboardTooManyCards" : "notFocalboard";
      return fail(code, 400, { issues: err.issues, max: MAX_FOCALBOARD_CARDS });
    }
    if (err instanceof ZipError) return fail("notFocalboard", 400, { issues: [err.message] });
    throw err;
  }
  const boards = focalboardBoards(archive);
  if (boards.length === 0) return fail("notFocalboard", 400, { issues: ["no board in the archive"] });
  const source = sourceId ? boards.find((b) => b.id === sourceId) : boards[0];
  if (!source) return fail("notFocalboard", 400, { issues: ["board not found in the archive"] });

  let boardName: string | null = null;
  const existingColumns = new Set<string>();
  const existingFieldNames = new Set<string>();
  if (boardId) {
    const board = await prisma.board.findUnique({
      where: { id: boardId },
      select: { name: true, columns: { select: { name: true } }, customFields: { select: { name: true } } },
    });
    if (!board) return fail("notFound", 404);
    boardName = board.name;
    for (const c of board.columns) existingColumns.add(c.name.toLowerCase());
    for (const f of board.customFields) existingFieldNames.add(f.name.trim().toLowerCase());
  }

  const locale = await getLocale();
  let mapped;
  try {
    mapped = mapFocalboardBoard(archive, source.id, {
      existingFieldNames,
      fieldRoom: Math.max(0, MAX_FIELDS_PER_BOARD - existingFieldNames.size),
      text: {
        noValue: t("focalboardNoValue", locale),
        allCards: t("focalboardAllCards", locale),
        fallbackName: t("focalboardDefaultBoardName", locale),
        author: "Focalboard",
      },
    });
  } catch (err) {
    if (err instanceof FocalboardFormatError) {
      const code = err.code === "tooManyCards" ? "focalboardTooManyCards" : "notFocalboard";
      return fail(code, 400, { issues: err.issues, max: MAX_FOCALBOARD_CARDS });
    }
    throw err;
  }
  const parsed = exportBoardSchema.safeParse(mapped.board);
  if (!parsed.success) {
    return fail("notFocalboard", 400, { issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`) });
  }
  const board = parsed.data;

  // The archive's files for these cards: in the board's folder, by name.
  // Larger than ATTACHMENT_MAX_MB, or missing from the archive (Focalboard
  // writes an empty entry for a file it could not find): left out.
  const maxFile = maxAttachmentBytes();
  const byPath = new Map(entries.map((e) => [e.name, e]));
  const byName = new Map<string, ZipEntry>();
  for (const e of entries) if (!byName.has(baseName(e.name))) byName.set(baseName(e.name), e);
  const files: { cardId: string; fileName: string; entry: ZipEntry }[] = [];
  let filesTooLarge = 0;
  let filesMissing = 0;
  for (const f of mapped.files) {
    const entry = byPath.get(`${source.id}/${f.fileId}`) ?? byName.get(f.fileId);
    if (!entry || entry.size === 0 || baseName(entry.name) === "board.jsonl" || dirName(entry.name).includes("..")) filesMissing += 1;
    else if (entry.size > maxFile) filesTooLarge += 1;
    else files.push({ cardId: f.cardId, fileName: f.fileName, entry });
  }

  if (preview) {
    const columns = board.columns.map((c) => ({ name: c.name, cards: c.cards.length, exists: existingColumns.has(c.name.toLowerCase()) }));
    return Response.json({
      ok: true,
      preview: true,
      name: boardName ?? board.name,
      boards,
      board: source.id,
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
      skippedProperties: mapped.skippedProperties,
      templates: mapped.stats.templates,
      files: files.length,
      filesTooLarge,
      filesMissing,
      maxFileMb: Math.round(maxFile / 1024 / 1024),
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
    console.error("[import focalboard]", err);
    return fail("unknown", 500);
  }

  // After the commit: the board is in even if a file cannot be stored.
  const stored = await storeImportedFiles({
    boardId: result.boardId,
    cardIds: result.cardIds,
    uploaderId: user.id,
    files: files.map((f) => ({ cardId: f.cardId, fileName: f.fileName, read: () => f.entry.read() })),
  });

  await audit({
    action: "import.focalboard",
    actor: { id: user.id, name: user.username },
    target: { type: "board", id: result.boardId, name: boardName ?? board.name },
    details: {
      into: !!boardId,
      cards: result.stats.cards,
      columns: result.stats.columns,
      comments: result.stats.comments,
      fields: board.fields.length,
      templates: mapped.stats.templates,
      files: stored.stored,
      filesSkipped: stored.failed + filesTooLarge + filesMissing,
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
    filesSkipped: stored.failed + filesTooLarge + filesMissing,
  });
}
