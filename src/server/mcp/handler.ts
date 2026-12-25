// The MCP endpoint (POST /api/mcp): the Model Context Protocol over Streamable
// HTTP, so an assistant can use Kanbun through the tools in ./tools.ts.
//
// - Off unless MCP_ENABLED is set (404 otherwise).
// - Signs in with a personal access token, exactly like the REST API, and
//   shares its rate limit: the assistant can do what the token can and nothing
//   more. A read-only token only gets the read tools.
// - Stateless: every POST is answered on its own with application/json. No
//   sessions, no GET stream, no server-initiated messages.
// - Speaks 2026-07-28 (per-request _meta, server/discover, mirrored headers)
//   and the older initialize-based revisions back to 2025-03-26, which most
//   clients still use.
// - Never sends board data anywhere by itself: it only answers requests.

import type { NextRequest } from "next/server";
import { getLimiter } from "@/lib/limiter";
import { APP_VERSION } from "@/lib/version";
import {
  DEFAULT_LEGACY_VERSION,
  META_SERVER_INFO,
  RPC,
  SUPPORTED_VERSIONS,
  classifyMessage,
  headerMismatch,
  isModern,
  mcpEnabled,
  negotiateLegacy,
  rpcError,
  rpcResult,
  type RpcId,
  type RpcRequest,
} from "@/lib/mcp";
import { authenticate, errorResponse, rateLimitPerMinute, RATE_WINDOW_MS, type ApiContext } from "@/server/api/http";
import { readTextLimited, sameOrigin } from "@/server/transfer/http";
import { callTool, toolListing, toolsFor } from "./tools";

const MAX_BODY_BYTES = 1_000_000;

const SERVER_INFO = { name: "kanbun", title: "Kanbun", version: APP_VERSION };

const INSTRUCTIONS =
  "Kanbun is a kanban board. Find boards with list_boards and cards with search_cards or list_cards. " +
  "get_board gives the column, tag and member ids that create_card, move_card and update_card take. " +
  "Every change is made as the token's owner and shows in the card's history.";

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

/** GET, DELETE and other methods: there is no stream and no session to end. */
export function methodNotAllowed(): Response {
  if (!mcpEnabled()) return disabled();
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}

function disabled(): Response {
  return errorResponse(404, "not_found", "The MCP endpoint is turned off on this instance.");
}

export async function handleMcpPost(req: NextRequest): Promise<Response> {
  if (!mcpEnabled()) return disabled();
  // Browsers on other sites must not reach it (DNS rebinding, stolen tokens
  // pasted into a page); assistants call it from servers or apps without Origin.
  if (!sameOrigin(req)) return json(rpcError(null, RPC.invalidRequest, "Origin not allowed."), 403);

  const auth = await authenticate(req);
  if (auth instanceof Response) return auth;

  const limit = await getLimiter().hit(`api:${auth.token.id}`, rateLimitPerMinute(), RATE_WINDOW_MS);
  if (!limit.allowed) {
    const retry = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000));
    return errorResponse(429, "rate_limited", "Rate limit exceeded. Try again later.", {
      headers: { "Retry-After": String(retry) },
    });
  }

  const text = await readTextLimited(req, MAX_BODY_BYTES);
  if (text === null) return json(rpcError(null, RPC.invalidRequest, "The body is too large."), 413);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return json(rpcError(null, RPC.parseError, "The body is not valid JSON."), 400);
  }

  const parsed = classifyMessage(value);
  if (parsed.kind === "invalid") return json(rpcError(null, RPC.invalidRequest, parsed.reason), 400);
  // Clients send no responses (the server asks nothing) and the notifications
  // they send (initialized, cancelled) need nothing from a stateless server.
  if (parsed.kind === "response") return json(rpcError(null, RPC.invalidRequest, "This server sends no requests."), 400);
  if (parsed.kind === "notification") return new Response(null, { status: 202 });

  const message = parsed.message;
  const { id } = message;

  // The handshake of the initialize-based revisions.
  if (message.method === "initialize") {
    const version = negotiateLegacy(message.params?.protocolVersion);
    return json(
      rpcResult(id, {
        protocolVersion: version,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      })
    );
  }

  const header = req.headers.get("mcp-protocol-version");
  const version = header?.trim() || DEFAULT_LEGACY_VERSION;
  if (!SUPPORTED_VERSIONS.includes(version)) {
    return json(
      rpcError(id, RPC.unsupportedVersion, "Unsupported protocol version", { supported: SUPPORTED_VERSIONS, requested: version }),
      400
    );
  }
  const modern = isModern(version);
  if (modern) {
    const problem = headerMismatch(req.headers, version, message);
    if (problem) return json(rpcError(id, RPC.headerMismatch, `Header mismatch: ${problem}`), 400);
  }

  try {
    const result = await dispatch(auth, message, id, modern);
    if ("error" in result) return json(result, modern && result.error.code === RPC.methodNotFound ? 404 : 200);
    return json(result);
  } catch (err) {
    console.error("[mcp]", err);
    return json(rpcError(id, RPC.internalError, "Something went wrong."), 500);
  }
}

type Reply = ReturnType<typeof rpcResult> | ReturnType<typeof rpcError>;

async function dispatch(ctx: ApiContext, message: RpcRequest, id: RpcId, modern: boolean): Promise<Reply> {
  // 2026-07-28 results say they are complete (not waiting for client input).
  const done = (result: Record<string, unknown>) => rpcResult(id, modern ? { resultType: "complete", ...result } : result);
  const params = message.params ?? {};

  switch (message.method) {
    case "ping":
      return done({});

    case "server/discover":
      return done({
        supportedVersions: SUPPORTED_VERSIONS,
        capabilities: { tools: {} },
        instructions: INSTRUCTIONS,
        _meta: { [META_SERVER_INFO]: SERVER_INFO },
      });

    case "tools/list":
      // One page: the list is short. It depends on the token's scope only.
      return done({ tools: toolsFor(ctx.token.scopes).map(toolListing) });

    case "tools/call": {
      const name = params.name;
      if (typeof name !== "string") return rpcError(id, RPC.invalidParams, "params.name is required.");
      const args = params.arguments ?? {};
      if (typeof args !== "object" || args === null || Array.isArray(args)) {
        return rpcError(id, RPC.invalidParams, "params.arguments must be an object.");
      }
      const tool = toolsFor(ctx.token.scopes).find((t) => t.name === name);
      if (!tool) {
        const exists = toolsFor("write").some((t) => t.name === name);
        return rpcError(
          id,
          RPC.invalidParams,
          exists ? `The tool ${name} needs a token with the write scope.` : `Unknown tool: ${name}`
        );
      }
      return done(await callTool(ctx, tool, args as Record<string, unknown>));
    }

    // Asked for by some clients even when the capability is not declared.
    case "resources/list":
      return done({ resources: [] });
    case "resources/templates/list":
      return done({ resourceTemplates: [] });
    case "prompts/list":
      return done({ prompts: [] });

    default:
      return rpcError(id, RPC.methodNotFound, `Method not found: ${message.method}`);
  }
}
