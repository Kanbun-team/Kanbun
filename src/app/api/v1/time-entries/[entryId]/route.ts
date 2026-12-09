import { apiRoute, noContent } from "@/server/api/http";
import { removeTimeEntry } from "@/server/api/time-tracking";

export const dynamic = "force-dynamic";

export const DELETE = apiRoute<{ entryId: string }>("write", async (ctx, _req, { entryId }) => {
  await removeTimeEntry(ctx, entryId);
  return noContent();
});
