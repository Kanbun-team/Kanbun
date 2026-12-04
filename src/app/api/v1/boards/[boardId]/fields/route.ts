import { apiRoute } from "@/server/api/http";
import { listCustomFields } from "@/server/api/service";

export const dynamic = "force-dynamic";

// Custom field definitions are managed in board settings; the API lists them
// so scripts can read and write card values (docs/CUSTOM_FIELDS.md).
export const GET = apiRoute<{ boardId: string }>("read", (ctx, _req, { boardId }) => listCustomFields(ctx, boardId));
