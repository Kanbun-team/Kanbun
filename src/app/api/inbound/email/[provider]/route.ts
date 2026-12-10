import type { NextRequest } from "next/server";
import { handleInboundEmail } from "@/server/inbound-http";

// Mail services post the mail for INBOUND_EMAIL_DOMAIN here. No session: see
// src/server/inbound-http.ts for how they authenticate. Left out of the proxy
// matcher in src/proxy.ts so uploads are neither redirected nor buffered.

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  return handleInboundEmail(provider, req);
}
