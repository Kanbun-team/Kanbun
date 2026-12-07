import { apiRoute, created, readJson } from "@/server/api/http";
import { listCustomFields } from "@/server/api/service";
import { createCustomField } from "@/server/api/custom-fields";

export const dynamic = "force-dynamic";

// Custom field definitions of a board (docs/CUSTOM_FIELDS.md). Anyone on the
// board lists them; board owners and admins create them.
export const GET = apiRoute<{ boardId: string }>("read", (ctx, _req, { boardId }) => listCustomFields(ctx, boardId));

export const POST = apiRoute<{ boardId: string }>("write", async (ctx, req, { boardId }) =>
  created(await createCustomField(ctx, boardId, await readJson(req)))
);
