import { apiRoute, created, readJson } from "@/server/api/http";
import { createTimeEntry, listTimeEntries } from "@/server/api/time-tracking";

export const dynamic = "force-dynamic";

export const GET = apiRoute<{ cardId: string }>("read", (ctx, _req, { cardId }) => listTimeEntries(ctx, cardId));

export const POST = apiRoute<{ cardId: string }>("write", async (ctx, req, { cardId }) =>
  created(await createTimeEntry(ctx, cardId, await readJson(req)))
);
