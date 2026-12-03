import type { NextRequest } from "next/server";
import { prisma } from "@/lib/db-local";
import { loadBoardAccess } from "@/server/board-access";
import { isInlineImage } from "@/lib/attachments";
import { attachmentFileResponse } from "@/server/attachment-files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Download or preview an attachment: GET /api/attachments/<id>, with
// `?download=1` to force a download, or `?thumb=1` for the small WebP preview
// of a large image (the original when there is none, see
// attachment-thumbnails.ts). Only raster images are served inline; the
// headers are set in attachmentFileResponse (src/server/attachment-files.ts).

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const attachment = await prisma.cardAttachment.findUnique({
    where: { id },
    select: {
      fileName: true,
      mimeType: true,
      storageKey: true,
      width: true,
      card: { select: { column: { select: { boardId: true } } } },
    },
  });
  if (!attachment) return new Response("Not found", { status: 404 });
  try {
    await loadBoardAccess(attachment.card.column.boardId, "view");
  } catch {
    // Same answer whether the file exists or not.
    return new Response("Not found", { status: 404 });
  }

  const inline = isInlineImage(attachment.mimeType) && req.nextUrl.searchParams.get("download") !== "1";
  const thumb = inline && req.nextUrl.searchParams.get("thumb") === "1";
  const res = await attachmentFileResponse(attachment, { inline, thumb });
  return res ?? new Response("Not found", { status: 404 });
}
