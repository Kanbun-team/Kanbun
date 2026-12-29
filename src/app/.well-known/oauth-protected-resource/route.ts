// RFC 9728 metadata of the MCP endpoint, at the root for clients that do not
// add the resource's path (docs/MCP.md).
import { preflight, protectedResourceMetadata } from "@/server/oauth-http";

export const dynamic = "force-dynamic";
export const GET = protectedResourceMetadata;
export const OPTIONS = preflight;
