import { apiRoute, created } from "@/server/api/http";
import { listAttachments, uploadAttachment } from "@/server/api/attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = apiRoute<{ cardId: string }>("read", (ctx, _req, { cardId }) => listAttachments(ctx, cardId));

// multipart/form-data with the file in `file`, up to ATTACHMENT_MAX_MB (not
// the 1 MB JSON limit). api/v1 is left out of the proxy, so the body is
// streamed here unbuffered and only read after the access check.
export const POST = apiRoute<{ cardId: string }>("write", async (ctx, req, { cardId }) =>
  created(await uploadAttachment(ctx, cardId, req))
);
