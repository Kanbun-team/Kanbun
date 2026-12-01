import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/db-local";
import { ActionError } from "@/lib/action-result";
import { loadBoardAccess } from "@/server/board-access";
import { maxAttachmentBytes } from "@/server/attachment-storage";
import { readUploadedFile, storeCardAttachment } from "@/server/attachment-files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Upload one file to a card: POST /api/attachments?cardId=... with a
// multipart body holding `file`. A route handler rather than a server action
// because server action bodies are capped at 2 MB. This path is left out of
// the proxy (src/proxy.ts) so the body is not buffered there; access is
// checked here before the body is read. Reading, storing and the thumbnail
// are in src/server/attachment-files.ts, shared with the REST API.

const STATUS: Record<string, number> = { unauthorized: 401, forbidden: 403, notFound: 404, invalid: 400 };

function fail(error: string, status = STATUS[error] ?? 500) {
  return Response.json({ ok: false, error }, { status });
}

/** Same-origin check, like the one Next.js applies to server actions. */
function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return fail("forbidden");
  if (!(await auth())?.user?.id) return fail("unauthorized");
  const cardId = req.nextUrl.searchParams.get("cardId") ?? "";
  if (!cardId) return fail("invalid");
  const card = await prisma.taskCard.findUnique({
    where: { id: cardId },
    select: { id: true, column: { select: { boardId: true } } },
  });
  if (!card) return fail("notFound");
  const boardId = card.column.boardId;
  let access;
  try {
    access = await loadBoardAccess(boardId);
  } catch (err) {
    return fail(err instanceof ActionError ? err.code : "unknown");
  }

  const read = await readUploadedFile(req, maxAttachmentBytes());
  if ("error" in read) {
    if (read.error === "tooLarge") return fail("tooLarge", 413);
    return read.error === "empty" ? fail("empty", 400) : fail("invalid");
  }
  const stored = await storeCardAttachment({ cardId, boardId, userId: access.userId, file: read.file });
  if ("error" in stored) return stored.error === "storage" ? fail("unknown", 503) : fail("notFound");
  return Response.json({ ok: true, attachment: stored.attachment }, { status: 201 });
}
