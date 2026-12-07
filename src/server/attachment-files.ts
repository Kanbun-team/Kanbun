// Card attachments end to end: reading an upload with the size limit,
// storing it (local disk or S3, plus the WebP thumbnail), removing it, and
// serving the file with safe headers. Shared by the app's routes
// (src/app/api/attachments), the card panel's delete action and the REST API,
// so files, card history, live updates and webhooks are the same either way.
// Callers check board access before calling these.

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db-local";
import { publishBoard } from "@/lib/realtime";
import { logActivity } from "@/server/activity";
import { emitBoardEvent } from "@/server/webhooks";
import { contentDisposition, imageSize, resolveMimeType, sanitizeFileName, sniffImageType } from "@/lib/attachments";
import {
  AttachmentNotFoundError,
  newStorageKey,
  openAttachmentFile,
  removeAttachmentFiles,
  saveAttachmentFile,
} from "@/server/attachment-storage";
import { openThumbnail, storeThumbnail, THUMB_TYPE, wantsThumbnail } from "@/server/attachment-thumbnails";

/** Multipart framing adds a little; anything far beyond the limit is refused unread. */
const MULTIPART_SLACK = 64 * 1024;

export type UploadReadError = "tooLarge" | "invalid" | "empty";

/**
 * The `file` field of a multipart body, at most `max` bytes. The declared
 * length can be missing (chunked uploads) or wrong, so the body is also
 * counted while it is read and reading stops once it is too big.
 */
export async function readUploadedFile(req: Request, max: number): Promise<{ file: File } | { error: UploadReadError }> {
  const limit = max + MULTIPART_SLACK;
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > limit) return { error: "tooLarge" };
  let received = 0;
  const body = req.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (received > limit) controller.error(new Error("tooLarge"));
        else controller.enqueue(chunk);
      },
    })
  );
  let file: FormDataEntryValue | null;
  try {
    const capped = new Request(req.url, { method: "POST", headers: req.headers, body, duplex: "half" } as RequestInit);
    file = (await capped.formData()).get("file");
  } catch {
    return { error: received > limit ? "tooLarge" : "invalid" };
  }
  if (!file || typeof file === "string") return { error: "invalid" };
  if (file.size === 0) return { error: "empty" };
  if (file.size > max) return { error: "tooLarge" };
  return { file };
}

function refresh(boardId: string, cardId: string): void {
  revalidatePath(`/tasks/${boardId}`);
  revalidatePath(`/tasks/${boardId}/cards/${cardId}`);
  publishBoard(boardId);
}

export const storedAttachmentSelect = {
  id: true,
  cardId: true,
  fileName: true,
  mimeType: true,
  size: true,
  width: true,
  height: true,
  createdAt: true,
} as const;

/**
 * Stores an uploaded file on a card: the bytes (and a thumbnail for large
 * images) in the configured store, the row and an "added <file>" card history
 * entry in the database. `storage` when the store failed (disk full, S3
 * unreachable), `notFound` when the card went away meanwhile.
 */
export async function storeCardAttachment(input: { cardId: string; boardId: string; userId: string; file: File }) {
  const { cardId, boardId, userId, file } = input;
  const stored = await writeCardAttachment({
    cardId,
    boardId,
    uploaderId: userId,
    fileName: file.name,
    declaredType: file.type,
    bytes: new Uint8Array(await file.arrayBuffer()),
  });
  if ("error" in stored) return stored;
  refresh(boardId, cardId);
  emitBoardEvent(boardId, "card.updated", { cardId, actorId: userId, extra: { changes: ["attachments"] } });
  return stored;
}

/**
 * The storing part of storeCardAttachment, without refreshing pages or
 * emitting events, for callers outside a request (cards made from email).
 * `history: false` leaves out the card history entry, for files that come
 * with a card as it is created.
 */
export async function writeCardAttachment(input: {
  cardId: string;
  boardId: string;
  uploaderId: string | null;
  fileName: string;
  declaredType: string;
  bytes: Uint8Array;
  history?: boolean;
}) {
  const { cardId, boardId, uploaderId, bytes } = input;
  const sniffed = sniffImageType(bytes);
  const mimeType = resolveMimeType(input.declaredType, sniffed);
  const dims = sniffed ? imageSize(bytes, sniffed) : null;
  const fileName = sanitizeFileName(input.fileName);
  const storageKey = newStorageKey();

  try {
    await saveAttachmentFile(storageKey, bytes);
  } catch (err) {
    console.error("[attachments] store", err);
    return { error: "storage" as const };
  }
  // A small preview for the card panel. Best effort: without it the original
  // is shown, and the download route tries again later.
  if (wantsThumbnail(mimeType, dims?.width ?? null)) await storeThumbnail(storageKey, bytes);
  let attachment;
  try {
    attachment = await prisma.$transaction(async (tx) => {
      const row = await tx.cardAttachment.create({
        data: {
          cardId,
          uploaderId,
          fileName,
          mimeType,
          size: bytes.byteLength,
          storageKey,
          width: dims?.width ?? null,
          height: dims?.height ?? null,
        },
        select: storedAttachmentSelect,
      });
      if (input.history !== false) {
        await logActivity({ cardId, boardId, actorId: uploaderId, type: "attachmentAdded", data: { name: fileName } }, tx);
      }
      return row;
    });
  } catch (err) {
    // The card was deleted meanwhile, or the database failed: drop the orphan file (and thumbnail).
    await removeAttachmentFiles([storageKey]);
    console.error("[attachments] upload", err);
    return { error: "notFound" as const };
  }
  return { attachment };
}

/** Removes the row (with a card history entry) and then the stored file and thumbnail. */
export async function removeCardAttachment(
  attachment: { id: string; cardId: string; fileName: string; storageKey: string },
  boardId: string,
  actorId: string
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.cardAttachment.delete({ where: { id: attachment.id } });
    await logActivity(
      { cardId: attachment.cardId, boardId, actorId, type: "attachmentRemoved", data: { name: attachment.fileName } },
      tx
    );
  });
  await removeAttachmentFiles([attachment.storageKey]);
  refresh(boardId, attachment.cardId);
  emitBoardEvent(boardId, "card.updated", { cardId: attachment.cardId, actorId, extra: { changes: ["attachments"] } });
}

// Types a browser could render as a document if it ever ignored the
// disposition; they are served as opaque bytes.
const ACTIVE_TYPES = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|text\/javascript|application\/javascript|application\/pdf)$/;

/**
 * The stored file as a response, or null when it is missing from the store.
 * Only raster images may be `inline`; everything else (SVG and HTML included)
 * is a download, and the response is sandboxed with nosniff so nothing can
 * run in the app's origin. `thumb` serves the WebP preview of a large image
 * when there is one (the original otherwise). The file is streamed from the
 * store (local disk or S3), never redirected to, so access checks and headers
 * stay the same for both.
 */
export async function attachmentFileResponse(
  attachment: { fileName: string; mimeType: string; storageKey: string; width: number | null },
  options: { inline: boolean; thumb: boolean; cacheControl?: string }
): Promise<Response | null> {
  let file: Awaited<ReturnType<typeof openAttachmentFile>> | null = null;
  let type = ACTIVE_TYPES.test(attachment.mimeType) ? "application/octet-stream" : attachment.mimeType;
  if (options.thumb && wantsThumbnail(attachment.mimeType, attachment.width)) {
    file = await openThumbnail(attachment.storageKey);
    if (file) type = THUMB_TYPE;
  }
  if (!file) {
    try {
      file = await openAttachmentFile(attachment.storageKey);
    } catch (err) {
      if (!(err instanceof AttachmentNotFoundError)) console.error("[attachments] download", err);
      return null;
    }
  }
  return new Response(file.stream, {
    headers: {
      "Content-Type": type,
      ...(file.size !== null ? { "Content-Length": String(file.size) } : {}),
      "Content-Disposition": contentDisposition(attachment.fileName, options.inline),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": options.cacheControl ?? "private, max-age=3600",
    },
  });
}
