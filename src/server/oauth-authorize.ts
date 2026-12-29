// Checks an OAuth authorization request (the query of /oauth/authorize, and
// the same values again when the consent form is sent). Until the client and
// its redirect URI are known to be good, problems are shown on Kanbun's own
// page; after that they go back to the client as `error=...` (RFC 6749 4.1.2.1).

import {
  authorizationRedirect,
  isValidChallenge,
  redirectUriMatches,
  requestedScope,
  resourceMatches,
  type OAuthScope,
} from "@/lib/oauth";
import { OAuthFailure, issuer, mcpResource, resolveClient, type ResolvedClient } from "./oauth";

export type AuthorizeParams = Partial<
  Record<"client_id" | "redirect_uri" | "response_type" | "code_challenge" | "code_challenge_method" | "state" | "scope" | "resource", string>
>;

export type AuthorizeCheck =
  | { kind: "page"; reason: string }
  | { kind: "redirect"; url: string }
  | {
      kind: "ok";
      client: ResolvedClient;
      redirectUri: string;
      scope: OAuthScope;
      state: string | null;
      codeChallenge: string;
    };

/** The first value of a search param (Next.js gives arrays for repeated keys). */
export function firstParams(raw: Record<string, string | string[] | undefined>): AuthorizeParams {
  const out: AuthorizeParams = {};
  for (const key of ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "scope", "resource"] as const) {
    const v = raw[key];
    const value = Array.isArray(v) ? v[0] : v;
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

export async function checkAuthorizeRequest(p: AuthorizeParams): Promise<AuthorizeCheck> {
  if (!p.client_id) return { kind: "page", reason: "client_id is missing." };
  let client: ResolvedClient;
  try {
    client = await resolveClient(p.client_id);
  } catch (err) {
    if (err instanceof OAuthFailure) return { kind: "page", reason: err.description };
    throw err;
  }
  // Without redirect_uri, a client with exactly one registered address uses it.
  const redirectUri = p.redirect_uri || (client.redirectUris.length === 1 ? client.redirectUris[0] : "");
  if (!redirectUri) return { kind: "page", reason: "redirect_uri is missing." };
  if (!redirectUriMatches(redirectUri, client.redirectUris)) {
    return { kind: "page", reason: "redirect_uri is not one of the addresses this app registered." };
  }

  const state = p.state ?? null;
  const back = (error: string, description: string): AuthorizeCheck => ({
    kind: "redirect",
    url: authorizationRedirect(redirectUri, { error, error_description: description, state }, issuer()),
  });
  if (p.response_type !== "code") return back("unsupported_response_type", "Only response_type=code is supported.");
  if (!p.code_challenge || !isValidChallenge(p.code_challenge)) return back("invalid_request", "A PKCE code_challenge is required.");
  if (p.code_challenge_method !== "S256") return back("invalid_request", "code_challenge_method must be S256.");
  if (!resourceMatches(p.resource, mcpResource())) return back("invalid_target", "This server only issues tokens for its MCP endpoint.");
  if (state !== null && state.length > 1000) return back("invalid_request", "state is too long.");

  return { kind: "ok", client, redirectUri, scope: requestedScope(p.scope), state, codeChallenge: p.code_challenge };
}
