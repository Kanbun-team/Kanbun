import type { NextRequest } from "next/server";
import { getLimiter } from "@/lib/limiter";
import { counterStore } from "@/lib/rate-limit-store";
import { clientIp } from "@/lib/rate-limit";
import { renderFeed } from "@/server/calendar-feeds";

// A read-only iCal subscription feed: /api/calendar/kcal_<64 hex>.ics. No
// session (calendar apps have none): the token in the path is the only
// credential and reads only this feed (src/server/calendar-feeds.ts). Left
// out of the proxy matcher in src/proxy.ts so it is never redirected to the
// login page.

export const dynamic = "force-dynamic";

const WINDOW_MS = 15 * 60_000;
/** Requests per client IP per 15 minutes that did not find a feed. */
const MISSES_PER_WINDOW = 30;
/** Requests per feed URL per 15 minutes (calendar apps poll every few minutes at most). */
const HITS_PER_FEED = 60;

const COMMON_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
} as const;

function plain(status: number, message: string, headers: Record<string, string> = {}): Response {
  return new Response(message + "\n", {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...COMMON_HEADERS, ...headers },
  });
}

function tooMany(resetAt: number): Response {
  const retry = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
  return plain(429, "Too many requests.", { "Retry-After": String(retry) });
}

// Unknown, revoked and no-longer-allowed feeds all get this same answer.
const notFound = () => plain(404, "Not found.");

export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const ip = clientIp(req.headers);
  const missKey = `calendar-miss:${ip}`;

  // An address that keeps asking for feeds that do not exist is stopped
  // before the database is asked again.
  const store = counterStore();
  if ((await store.get(missKey)) >= MISSES_PER_WINDOW) return tooMany(Date.now() + WINDOW_MS);
  const feedLimit = await getLimiter().hit(`calendar-feed:${token.slice(0, 80)}`, HITS_PER_FEED, WINDOW_MS);
  if (!feedLimit.allowed) return tooMany(feedLimit.resetAt);

  const feed = await renderFeed(token);
  if (!feed) {
    await store.increment(missKey, WINDOW_MS);
    return notFound();
  }

  const headers = {
    ...COMMON_HEADERS,
    "Content-Type": "text/calendar; charset=utf-8",
    "Content-Disposition": 'inline; filename="kanbun.ics"',
    // Private: the URL is a credential, so shared caches must not keep it.
    // Clients may reuse it for a few minutes and then revalidate with the ETag.
    "Cache-Control": "private, max-age=300, must-revalidate",
    ETag: feed.etag,
  };
  const match = req.headers.get("if-none-match");
  if (match && match.split(",").some((v) => v.trim().replace(/^W\//, "") === feed.etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(feed.body, { status: 200, headers });
}
