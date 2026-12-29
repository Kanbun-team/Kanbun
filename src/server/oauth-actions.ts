"use server";

// The consent screen's answer and disconnecting apps in Settings
// (docs/MCP.md). The consent form sends the authorization request again in
// hidden fields; it is checked again here, never trusted.

import { z } from "zod";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/auth";
import { ActionError } from "@/lib/action-result";
import { mcpEnabled } from "@/lib/mcp";
import { authorizationRedirect, type OAuthScope } from "@/lib/oauth";
import { audit } from "@/server/audit";
import { safeAction } from "@/server/safe-action";
import { createAuthorization, disconnectApp, issuer } from "@/server/oauth";
import { checkAuthorizeRequest, firstParams } from "@/server/oauth-authorize";

export async function answerAuthorizationAction(formData: FormData): Promise<void> {
  if (!mcpEnabled()) throw new ActionError("notFound");
  const user = await requireUser();
  const raw: Record<string, string> = {};
  for (const [k, v] of formData) if (typeof v === "string") raw[k] = v;
  const check = await checkAuthorizeRequest(firstParams(raw));
  if (check.kind === "page") throw new ActionError("invalid");
  if (check.kind === "redirect") redirect(check.url);

  const { client, redirectUri, state } = check;
  if (raw.decision !== "allow") {
    redirect(authorizationRedirect(redirectUri, { error: "access_denied", error_description: "The user said no.", state }, issuer()));
  }
  // The user may give less than the app asked for, never more.
  const chosen: OAuthScope = raw.access === "write" && check.scope === "write" ? "write" : "read";
  const { code, grantId, reconnected } = await createAuthorization({
    userId: user.id,
    client,
    scope: chosen,
    redirectUri,
    codeChallenge: check.codeChallenge,
  });
  await audit({
    action: "oauth.connect",
    actor: { id: user.id, name: user.username },
    target: { type: "oauthApp", id: grantId, name: client.name },
    details: { clientId: client.clientId, scope: chosen, redirectUri, reconnected },
  });
  redirect(authorizationRedirect(redirectUri, { code, state }, issuer()));
}

export async function disconnectAppAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const id = z.string().min(1).parse(formData.get("grantId"));
    const name = await disconnectApp(user.id, id);
    if (name === null) throw new ActionError("notFound");
    await audit({
      action: "oauth.disconnect",
      actor: { id: user.id, name: user.username },
      target: { type: "oauthApp", id, name },
    });
    revalidatePath("/settings");
  });
}
