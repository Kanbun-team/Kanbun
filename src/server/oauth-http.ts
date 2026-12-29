// The HTTP side of OAuth sign-in for the MCP endpoint (docs/MCP.md): the two
// metadata documents and the token, registration and revocation endpoints.
// All of them answer 404 while MCP is off. They use no cookies, so browser
// based clients may call them from any origin (CORS *), like the metadata
// of any public authorization server.

import type { NextRequest } from "next/server";
import { ZodError } from "zod";
import { getLimiter } from "@/lib/limiter";
import { mcpEnabled } from "@/lib/mcp";
import { resourceMatches, resourceMetadata, serverMetadata } from "@/lib/oauth";
import { clientIp } from "@/lib/rate-limit";
import { readTextLimited } from "@/server/transfer/http";
import { OAuthFailure, exchangeCode, issuer, mcpResource, refreshTokens, registerClient, revokeToken } from "./oauth";

const MAX_BODY_BYTES = 64 * 1024;
/** Token, registration and revocation requests per client IP per minute. */
const REQUESTS_PER_MINUTE = 60;
/** Registrations per client IP per hour. */
const REGISTRATIONS_PER_HOUR = 20;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", Pragma: "no-cache", ...CORS, ...extra } });
}

function oauthError(error: string, description: string, status = 400, extra: Record<string, string> = {}): Response {
  return json({ error, error_description: description }, status, extra);
}

function notFound(): Response {
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}

export function preflight(): Response {
  if (!mcpEnabled()) return notFound();
  return new Response(null, { status: 204, headers: CORS });
}

export function protectedResourceMetadata(): Response {
  if (!mcpEnabled()) return notFound();
  return json(resourceMetadata(issuer(), mcpResource()), 200, { "Cache-Control": "public, max-age=300" });
}

export function authorizationServerMetadata(): Response {
  if (!mcpEnabled()) return notFound();
  return json(serverMetadata(issuer()), 200, { "Cache-Control": "public, max-age=300" });
}

async function limited(req: NextRequest, key: string, max: number, windowMs: number): Promise<Response | null> {
  const hit = await getLimiter().hit(`${key}:${clientIp(req.headers)}`, max, windowMs);
  if (hit.allowed) return null;
  const retry = Math.max(1, Math.ceil((hit.resetAt - Date.now()) / 1000));
  return oauthError("slow_down", "Too many requests. Try again later.", 429, { "Retry-After": String(retry) });
}

/** The parameters of a form (application/x-www-form-urlencoded) or JSON body. */
async function readParams(req: NextRequest): Promise<Record<string, string> | Response> {
  const text = await readTextLimited(req, MAX_BODY_BYTES);
  if (text === null) return oauthError("invalid_request", "The body is too large.", 413);
  const type = req.headers.get("content-type") ?? "";
  if (/application\/json/i.test(type)) {
    try {
      const value = JSON.parse(text);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(value)) if (typeof v === "string") out[k] = v;
      return out;
    } catch {
      return oauthError("invalid_request", "The body is not a JSON object.");
    }
  }
  const out: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(text)) {
    if (k in out) return oauthError("invalid_request", `The parameter ${k} is repeated.`);
    out[k] = v;
  }
  return out;
}

function failureResponse(err: unknown): Response {
  if (err instanceof OAuthFailure) return oauthError(err.error, err.description, err.status);
  if (err instanceof ZodError) return oauthError("invalid_request", "The request is not valid.");
  console.error("[oauth]", err);
  return oauthError("server_error", "Something went wrong.", 500);
}

/** POST /api/oauth/token */
export async function handleToken(req: NextRequest): Promise<Response> {
  if (!mcpEnabled()) return notFound();
  const slow = await limited(req, "oauth-token", REQUESTS_PER_MINUTE, 60_000);
  if (slow) return slow;
  const params = await readParams(req);
  if (params instanceof Response) return params;
  // Public clients only: a client that tries to authenticate is told so.
  if (req.headers.get("authorization") || params.client_secret) {
    return oauthError("invalid_client", "Kanbun only supports public clients (token_endpoint_auth_method none).", 401);
  }
  const clientId = params.client_id;
  if (!clientId) return oauthError("invalid_request", "client_id is required.");
  if (!resourceMatches(params.resource, mcpResource())) {
    return oauthError("invalid_target", "Tokens are only issued for this instance's MCP endpoint.");
  }
  try {
    switch (params.grant_type) {
      case "authorization_code": {
        const { code, redirect_uri: redirectUri, code_verifier: codeVerifier } = params;
        if (!code || !redirectUri || !codeVerifier) {
          return oauthError("invalid_request", "code, redirect_uri and code_verifier are required.");
        }
        return json(await exchangeCode({ code, clientId, redirectUri, codeVerifier }));
      }
      case "refresh_token": {
        if (!params.refresh_token) return oauthError("invalid_request", "refresh_token is required.");
        return json(await refreshTokens({ refreshToken: params.refresh_token, clientId }));
      }
      default:
        return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
    }
  } catch (err) {
    return failureResponse(err);
  }
}

/** POST /api/oauth/register */
export async function handleRegister(req: NextRequest): Promise<Response> {
  if (!mcpEnabled()) return notFound();
  const slow =
    (await limited(req, "oauth-req", REQUESTS_PER_MINUTE, 60_000)) ??
    (await limited(req, "oauth-register", REGISTRATIONS_PER_HOUR, 60 * 60_000));
  if (slow) return slow;
  const text = await readTextLimited(req, MAX_BODY_BYTES);
  if (text === null) return oauthError("invalid_client_metadata", "The body is too large.", 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return oauthError("invalid_client_metadata", "The body is not valid JSON.");
  }
  try {
    return json(await registerClient(body), 201);
  } catch (err) {
    return failureResponse(err);
  }
}

/** POST /api/oauth/revoke (RFC 7009): always 200, whether the token existed or not. */
export async function handleRevoke(req: NextRequest): Promise<Response> {
  if (!mcpEnabled()) return notFound();
  const slow = await limited(req, "oauth-req", REQUESTS_PER_MINUTE, 60_000);
  if (slow) return slow;
  const params = await readParams(req);
  if (params instanceof Response) return params;
  try {
    await revokeToken(params.token ?? "");
  } catch (err) {
    return failureResponse(err);
  }
  return new Response(null, { status: 200, headers: { "Cache-Control": "no-store", ...CORS } });
}
