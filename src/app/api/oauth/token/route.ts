// OAuth token endpoint for apps connecting to the MCP endpoint (docs/MCP.md).
import { handleToken, preflight } from "@/server/oauth-http";

export const dynamic = "force-dynamic";
export const POST = handleToken;
export const OPTIONS = preflight;
