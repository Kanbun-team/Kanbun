import { apiRoute, created, readJson } from "@/server/api/http";
import { createChecklistItem, listChecklist } from "@/server/api/checklist";

export const dynamic = "force-dynamic";

export const GET = apiRoute<{ cardId: string }>("read", (ctx, _req, { cardId }) => listChecklist(ctx, cardId));

export const POST = apiRoute<{ cardId: string }>("write", async (ctx, req, { cardId }) =>
  created(await createChecklistItem(ctx, cardId, await readJson(req)))
);
