// OAuth revoke endpoint for apps connecting to the MCP endpoint (docs/MCP.md).
import { handleRevoke, preflight } from "@/server/oauth-http";

export const dynamic = "force-dynamic";
export const POST = handleRevoke;
export const OPTIONS = preflight;
