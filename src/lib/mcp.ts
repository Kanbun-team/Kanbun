// Pure helpers for the MCP endpoint (src/server/mcp): protocol versions,
// JSON-RPC shapes and the Streamable HTTP header rules. No database, so they
// can be unit tested. See docs/MCP.md.

/** Where the endpoint lives. */
export const MCP_PATH = "/api/mcp";

/**
 * Revisions with per-request metadata (`_meta` on every request, no
 * `initialize`, no sessions), newest first.
 */
export const MODERN_VERSIONS = ["2026-07-28"] as const;
/** Revisions that open with an `initialize` handshake, newest first. */
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
export const SUPPORTED_VERSIONS: readonly string[] = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];
/** What a request without MCP-Protocol-Version is taken to speak (the spec allows this). */
export const DEFAULT_LEGACY_VERSION = "2025-03-26";

export const META_VERSION = "io.modelcontextprotocol/protocolVersion";
export const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

export const RPC = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  headerMismatch: -32020,
  unsupportedVersion: -32022,
} as const;

export type RpcId = string | number;

export interface RpcRequest {
  jsonrpc: "2.0";
  id?: RpcId;
  method: string;
  params?: Record<string, unknown>;
}

/** MCP_ENABLED turns the endpoint on; it is off unless an admin sets it. */
export function mcpEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return /^(1|true|yes|on)$/i.test((env.MCP_ENABLED ?? "").trim());
}

export function isModern(version: string): boolean {
  return (MODERN_VERSIONS as readonly string[]).includes(version);
}

/**
 * The version a legacy client gets back from `initialize`: the one it asked
 * for when supported, else the newest legacy one (the client then decides
 * whether it can go on).
 */
export function negotiateLegacy(requested: unknown): string {
  return typeof requested === "string" && (LEGACY_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : LEGACY_VERSIONS[0];
}

/**
 * Decodes the `=?base64?...?=` form clients use for header values that are
 * not plain ASCII. Null when the value is not a valid header value.
 */
export function decodeHeaderValue(raw: string): string | null {
  const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(raw);
  if (m) {
    try {
      return Buffer.from(m[1], "base64").toString("utf8");
    } catch {
      return null;
    }
  }
  return /^[\x20-\x7e\t]*$/.test(raw) ? raw : null;
}

export type ParsedMessage =
  | { kind: "request"; message: RpcRequest & { id: RpcId } }
  | { kind: "notification"; message: RpcRequest }
  | { kind: "response" }
  | { kind: "invalid"; reason: string };

/** Sorts one parsed JSON body into what MCP over HTTP allows. */
export function classifyMessage(value: unknown): ParsedMessage {
  if (Array.isArray(value)) return { kind: "invalid", reason: "Batches are not supported: send one message per request." };
  if (!value || typeof value !== "object") return { kind: "invalid", reason: "The body must be a JSON-RPC object." };
  const v = value as Record<string, unknown>;
  if (v.jsonrpc !== "2.0") return { kind: "invalid", reason: 'jsonrpc must be "2.0".' };
  if (typeof v.method !== "string") {
    if ("result" in v || "error" in v) return { kind: "response" };
    return { kind: "invalid", reason: "method is required." };
  }
  if (v.params !== undefined && (typeof v.params !== "object" || v.params === null || Array.isArray(v.params))) {
    return { kind: "invalid", reason: "params must be an object." };
  }
  const message = { jsonrpc: "2.0" as const, method: v.method, params: v.params as Record<string, unknown> | undefined };
  if (v.id === undefined) return { kind: "notification", message };
  if (typeof v.id !== "string" && (typeof v.id !== "number" || !Number.isFinite(v.id))) {
    return { kind: "invalid", reason: "id must be a string or a number." };
  }
  return { kind: "request", message: { ...message, id: v.id } };
}

export function rpcResult(id: RpcId, result: unknown) {
  return { jsonrpc: "2.0" as const, id, result };
}

export function rpcError(id: RpcId | null, code: number, message: string, data?: unknown) {
  return {
    jsonrpc: "2.0" as const,
    ...(id === null ? {} : { id }),
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  };
}

/**
 * Checks the headers a 2026-07-28 request mirrors from its body: the version
 * in `_meta`, Mcp-Method, and Mcp-Name for the methods that name something.
 * Returns the problem, or null when they match.
 */
export function headerMismatch(
  headers: { get(name: string): string | null },
  version: string,
  message: RpcRequest
): string | null {
  const meta = message.params?._meta as Record<string, unknown> | undefined;
  const bodyVersion = meta?.[META_VERSION];
  if (bodyVersion !== undefined && bodyVersion !== version) {
    return `MCP-Protocol-Version header ${version} does not match _meta ${String(bodyVersion)}.`;
  }
  const method = headers.get("mcp-method");
  if (method === null) return "The Mcp-Method header is missing.";
  if (method !== message.method) return `Mcp-Method header ${method} does not match method ${message.method}.`;
  if (message.method === "tools/call" || message.method === "prompts/get" || message.method === "resources/read") {
    const bodyName = message.method === "resources/read" ? message.params?.uri : message.params?.name;
    const raw = headers.get("mcp-name");
    if (raw === null) return "The Mcp-Name header is missing.";
    const name = decodeHeaderValue(raw);
    if (name === null) return "The Mcp-Name header holds invalid characters.";
    if (name !== bodyName) return `Mcp-Name header ${name} does not match ${String(bodyName)}.`;
  }
  return null;
}
