import type { NextRequest } from "next/server";
import { handleScim } from "@/server/scim-http";

// Identity providers manage users here over SCIM 2.0. No session: see
// src/server/scim-http.ts for how they authenticate. Left out of the proxy
// matcher in src/proxy.ts so a request is never redirected to the login page.

export const dynamic = "force-dynamic";

async function handle(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  return handleScim((await params).path, req);
}

export { handle as DELETE, handle as GET, handle as PATCH, handle as POST, handle as PUT };
