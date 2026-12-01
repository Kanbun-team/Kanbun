import { apiRoute, noContent, readJson } from "@/server/api/http";
import { deleteAutomation, updateAutomation } from "@/server/api/automations";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute<{ ruleId: string }>("write", async (ctx, req, { ruleId }) =>
  updateAutomation(ctx, ruleId, await readJson(req))
);

export const DELETE = apiRoute<{ ruleId: string }>("write", async (ctx, _req, { ruleId }) => {
  await deleteAutomation(ctx, ruleId);
  return noContent();
});
