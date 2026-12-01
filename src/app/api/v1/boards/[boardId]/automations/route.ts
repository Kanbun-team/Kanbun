import { apiRoute, created, readJson } from "@/server/api/http";
import { listAutomations } from "@/server/api/service";
import { createAutomation } from "@/server/api/automations";

export const dynamic = "force-dynamic";

export const GET = apiRoute<{ boardId: string }>("read", (ctx, _req, { boardId }) => listAutomations(ctx, boardId));

export const POST = apiRoute<{ boardId: string }>("write", async (ctx, req, { boardId }) =>
  created(await createAutomation(ctx, boardId, await readJson(req)))
);
