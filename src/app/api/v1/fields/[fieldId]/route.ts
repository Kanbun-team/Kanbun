import { apiRoute, readJson } from "@/server/api/http";
import { deleteCustomField, getCustomField, updateCustomField } from "@/server/api/custom-fields";

export const dynamic = "force-dynamic";

// One custom field definition. Changing and deleting it is for board owners
// and admins (docs/CUSTOM_FIELDS.md).
export const GET = apiRoute<{ fieldId: string }>("read", (ctx, _req, { fieldId }) => getCustomField(ctx, fieldId));

export const PATCH = apiRoute<{ fieldId: string }>("write", async (ctx, req, { fieldId }) =>
  updateCustomField(ctx, fieldId, await readJson(req))
);

export const DELETE = apiRoute<{ fieldId: string }>("write", (ctx, _req, { fieldId }) => deleteCustomField(ctx, fieldId));
