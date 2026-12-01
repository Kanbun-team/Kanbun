import { apiRoute } from "@/server/api/http";
import { downloadAttachment } from "@/server/api/attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The file's bytes; `?thumb=1` for the WebP preview of a large image.
export const GET = apiRoute<{ attachmentId: string }>("read", (ctx, req, { attachmentId }) =>
  downloadAttachment(ctx, attachmentId, req.nextUrl.searchParams.get("thumb") === "1")
);
