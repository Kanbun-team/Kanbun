// RFC 8414 metadata of Kanbun's OAuth authorization server, which signs
// assistants in to the MCP endpoint (docs/MCP.md).
import { authorizationServerMetadata, preflight } from "@/server/oauth-http";

export const dynamic = "force-dynamic";
export const GET = authorizationServerMetadata;
export const OPTIONS = preflight;
