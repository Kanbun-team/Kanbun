// The one HTTP client for requests Kanbun makes to addresses users typed in:
// board webhooks (src/server/webhooks.ts) and chat notifications
// (src/server/chat-notifications.ts). It posts a JSON body once, with a
// timeout, without following redirects, and with the SSRF guard: only http(s)
// URLs, and every address the host name resolves to must be public, checked
// inside the connection's DNS lookup so the address that was checked is the
// one connected to. WEBHOOK_ALLOW_PRIVATE=1 lifts the address checks.

import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import type { LookupFunction } from "node:net";
import { allowPrivateTargets, checkWebhookUrl, isBlockedAddress } from "@/lib/webhooks";

const TIMEOUT_MS = 10_000;

export interface AttemptResult {
  ok: boolean;
  status: number | null;
  durationMs: number;
  error: string | null;
}

/** dns.lookup that refuses non-public addresses (unless allowed). */
export function guardedLookup(allowPrivate: boolean): LookupFunction {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, "", 0);
      const list = addresses as dns.LookupAddress[];
      if (list.length === 0) return callback(new Error("No address found."), "", 0);
      if (!allowPrivate && list.some((a) => isBlockedAddress(a.address))) {
        const blocked = Object.assign(new Error("The host resolves to a private or reserved address."), {
          code: "EBLOCKED",
        });
        return callback(blocked, "", 0);
      }
      if (options.all) (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
      else callback(null, list[0].address, list[0].family);
    });
  };
}

/**
 * POSTs `body` as JSON to `rawUrl` once and reports the outcome. Never throws.
 * A 2xx answer is a success; anything else, a timeout or a refused address is
 * a failure with a short error text for the delivery log.
 */
export function postJson(rawUrl: string, body: string, headers: Record<string, string>): Promise<AttemptResult> {
  const started = Date.now();
  const allowPrivate = allowPrivateTargets();
  const check = checkWebhookUrl(rawUrl, allowPrivate);
  if (!check.ok) {
    return Promise.resolve({ ok: false, status: null, durationMs: 0, error: `URL not allowed (${check.reason}).` });
  }
  const url = check.url;
  const client = url.protocol === "https:" ? https : http;

  return new Promise((resolve) => {
    let settled = false;
    const done = (r: Omit<AttemptResult, "durationMs">) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...r, durationMs: Date.now() - started });
    };
    const req = client.request(
      url,
      {
        method: "POST",
        lookup: guardedLookup(allowPrivate),
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), ...headers },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        // Redirects are not followed: the target could point anywhere.
        res.resume();
        res.on("end", () =>
          done({ ok: status >= 200 && status < 300, status, error: status >= 200 && status < 300 ? null : `HTTP ${status}` })
        );
        res.on("error", (err) => done({ ok: false, status, error: err.message }));
      }
    );
    const timer = setTimeout(() => {
      req.destroy(new Error("Timed out after 10 seconds."));
    }, TIMEOUT_MS);
    req.on("error", (err) => done({ ok: false, status: null, error: err.message.slice(0, 300) }));
    req.end(body);
  });
}

/** Client errors other than timeouts and rate limits will not get better on a retry. */
export function isHopeless(status: number | null): boolean {
  return status !== null && status >= 400 && status < 500 && ![408, 429].includes(status);
}
