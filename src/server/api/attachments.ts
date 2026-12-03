// REST API: card attachments. Anyone who can open the card can list,
// download and upload; the uploader or a board owner or admin can delete,
// like in the card panel. Files go through src/server/attachment-files.ts, so
// they land in the configured store (local disk or S3) with the same
// thumbnail and size limit as uploads from the app.

import type { NextRequest } from "next/server";
import { prisma } from "@/lib/db-local";
import { canManageBoard, type AccessNeed } from "@/server/board-access";
import { maxAttachmentBytes } from "@/server/attachment-storage";
import { wantsThumbnail } from "@/server/attachment-thumbnails";
import {
  attachmentFileResponse,
  readUploadedFile,
  removeCardAttachment,
  storeCardAttachment,
} from "@/server/attachment-files";
import { ApiError, notFound, type ApiContext } from "./http";
import { access, loadCard } from "./service";
import { attachmentInclude, attachmentJson } from "./serialize";

type Row = Parameters<typeof attachmentJson>[0];
const json = (a: Row) => attachmentJson(a, wantsThumbnail(a.mimeType, a.width));

/** A card's files, oldest first (the card panel's order). */
export async function listAttachments(ctx: ApiContext, cardId: string) {
  await loadCard(ctx, cardId, "view");
  const rows = await prisma.cardAttachment.findMany({
    where: { cardId },
    include: attachmentInclude,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return { data: rows.map(json) };
}

/**
 * Upload from a `multipart/form-data` body with the file in the `file` field.
 * Access is checked before the body is read, and the body is read with the
 * ATTACHMENT_MAX_MB cap rather than the 1 MB JSON limit.
 */
export async function uploadAttachment(ctx: ApiContext, cardId: string, req: NextRequest) {
  const { card } = await loadCard(ctx, cardId);
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("multipart/form-data")) {
    throw new ApiError(415, "unsupported_media_type", 'Send the file as multipart/form-data in a field named "file".');
  }
  const max = maxAttachmentBytes();
  const read = await readUploadedFile(req, max);
  if ("error" in read) {
    if (read.error === "tooLarge") {
      const mb = Math.round((max / (1024 * 1024)) * 10) / 10;
      throw new ApiError(413, "payload_too_large", `The file is larger than the ${mb} MB limit.`, { maxBytes: max });
    }
    if (read.error === "empty") throw new ApiError(422, "validation_failed", "The file is empty.");
    throw new ApiError(400, "bad_request", 'The body must be multipart/form-data with the file in a field named "file".');
  }
  const stored = await storeCardAttachment({ cardId, boardId: card.column.boardId, userId: ctx.user.id, file: read.file });
  if ("error" in stored) {
    if (stored.error === "storage") {
      throw new ApiError(503, "storage_unavailable", "The file could not be stored. Try again later.");
    }
    throw notFound("Card");
  }
  return json(await prisma.cardAttachment.findUniqueOrThrow({ where: { id: stored.attachment.id }, include: attachmentInclude }));
}

/** 404 when there is no such attachment, 403 without access to its board. */
async function loadAttachment(ctx: ApiContext, attachmentId: string, need: AccessNeed = "edit") {
  const attachment = await prisma.cardAttachment.findUnique({
    where: { id: attachmentId },
    include: { ...attachmentInclude, card: { select: { column: { select: { boardId: true } } } } },
  });
  if (!attachment) throw notFound("Attachment");
  const boardAccess = await access(ctx, attachment.card.column.boardId, need);
  return { attachment, boardAccess, boardId: attachment.card.column.boardId };
}

export async function getAttachment(ctx: ApiContext, attachmentId: string) {
  return json((await loadAttachment(ctx, attachmentId, "view")).attachment);
}

/**
 * The file itself, always as a download (`Content-Disposition: attachment`),
 * or with `thumb` the WebP preview of a large image when there is one.
 */
export async function downloadAttachment(ctx: ApiContext, attachmentId: string, thumb: boolean) {
  const { attachment } = await loadAttachment(ctx, attachmentId, "view");
  const res = await attachmentFileResponse(attachment, { inline: false, thumb, cacheControl: "no-store" });
  if (!res) throw new ApiError(404, "not_found", "The attachment's file is missing from storage.");
  return res;
}

export async function deleteAttachment(ctx: ApiContext, attachmentId: string) {
  const { attachment, boardAccess, boardId } = await loadAttachment(ctx, attachmentId);
  if (attachment.uploaderId !== ctx.user.id && !canManageBoard(boardAccess)) {
    throw new ApiError(403, "forbidden", "Only the uploader or a board owner or admin can delete this file.");
  }
  await removeCardAttachment(attachment, boardId, ctx.user.id);
}
