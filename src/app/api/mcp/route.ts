import type { NextRequest } from "next/server";
import { handleMcpPost, methodNotAllowed } from "@/server/mcp/handler";

// The MCP endpoint for assistants; see docs/MCP.md.
export const dynamic = "force-dynamic";

export function POST(req: NextRequest) {
  return handleMcpPost(req);
}

export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
