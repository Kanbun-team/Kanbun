import { apiRoute, noContent } from "@/server/api/http";
import { deleteAttachment, getAttachment } from "@/server/api/attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = apiRoute<{ attachmentId: string }>("read", (ctx, _req, { attachmentId }) =>
  getAttachment(ctx, attachmentId)
);

export const DELETE = apiRoute<{ attachmentId: string }>("write", async (ctx, _req, { attachmentId }) => {
  await deleteAttachment(ctx, attachmentId);
  return noContent();
});
