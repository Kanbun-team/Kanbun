// RFC 9728 metadata of the MCP endpoint at /api/mcp (docs/MCP.md).
import { preflight, protectedResourceMetadata } from "@/server/oauth-http";

export const dynamic = "force-dynamic";
export const GET = protectedResourceMetadata;
export const OPTIONS = preflight;
