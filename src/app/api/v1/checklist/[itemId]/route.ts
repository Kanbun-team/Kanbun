import { apiRoute, noContent, readJson } from "@/server/api/http";
import { removeChecklistItem, updateChecklistItem } from "@/server/api/checklist";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute<{ itemId: string }>("write", async (ctx, req, { itemId }) =>
  updateChecklistItem(ctx, itemId, await readJson(req))
);

export const DELETE = apiRoute<{ itemId: string }>("write", async (ctx, _req, { itemId }) => {
  await removeChecklistItem(ctx, itemId);
  return noContent();
});
