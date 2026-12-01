import { apiRoute, created, readJson } from "@/server/api/http";
import { createTag, listTags } from "@/server/api/service";

export const dynamic = "force-dynamic";

export const GET = apiRoute<{ boardId: string }>("read", (ctx, _req, { boardId }) => listTags(ctx, boardId));

export const POST = apiRoute<{ boardId: string }>("write", async (ctx, req, { boardId }) =>
  created(await createTag(ctx, boardId, await readJson(req)))
);
