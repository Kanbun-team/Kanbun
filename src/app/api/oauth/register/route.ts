// OAuth register endpoint for apps connecting to the MCP endpoint (docs/MCP.md).
import { handleRegister, preflight } from "@/server/oauth-http";

export const dynamic = "force-dynamic";
export const POST = handleRegister;
export const OPTIONS = preflight;
