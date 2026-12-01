"use server";

import { prisma } from "@/lib/db-local";
import { ActionError } from "@/lib/action-result";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import { safeAction } from "@/server/safe-action";
import { removeCardAttachment } from "@/server/attachment-files";

// Uploads go through the route handler in src/app/api/attachments (server
// action bodies are capped at 2 MB); deleting is a plain action.

/** The uploader or a board manager may delete; the row and the file both go. */
export async function deleteAttachmentAction(formData: FormData) {
  return safeAction(async () => {
    const attachmentId = String(formData.get("attachmentId") ?? "");
    const attachment = await prisma.cardAttachment.findUnique({
      where: { id: attachmentId },
      select: {
        cardId: true,
        fileName: true,
        storageKey: true,
        uploaderId: true,
        card: { select: { column: { select: { boardId: true } } } },
      },
    });
    if (!attachment) throw new ActionError("notFound");
    const boardId = attachment.card.column.boardId;
    const access = await loadBoardAccess(boardId);
    if (attachment.uploaderId !== access.userId && !canManageBoard(access)) throw new ActionError("forbidden");
    await removeCardAttachment({ id: attachmentId, ...attachment }, boardId, access.userId);
  });
}
