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

export interface JsonResult {
  /** HTTP status, null when no answer came (refused address, timeout, network). */
  status: number | null;
  /** The parsed body when the answer was JSON, else null. */
  json: unknown;
  /** Short reason when there was no answer, the body was too large or not JSON. */
  error: string | null;
  /** The reason as a code: "blocked", "url", "timeout", "network", "tooLarge", "notJson". */
  code: "blocked" | "url" | "timeout" | "network" | "tooLarge" | "notJson" | null;
}

/**
 * Sends one request to an address a user typed in (the PLANKA import, see
 * docs/IMPORT_PLANKA.md) and reads a JSON answer, with the same guard as
 * postJson: http(s) only, public addresses only (unless
 * WEBHOOK_ALLOW_PRIVATE=1), checked inside the DNS lookup, no redirects.
 * The answer is read up to `maxBytes`. Never throws.
 */
export function requestJson(
  rawUrl: string,
  init: { method?: "GET" | "POST" | "DELETE"; headers?: Record<string, string>; body?: unknown; maxBytes: number; timeoutMs?: number }
): Promise<JsonResult> {
  const allowPrivate = allowPrivateTargets();
  const check = checkWebhookUrl(rawUrl, allowPrivate);
  if (!check.ok) {
    return Promise.resolve({ status: null, json: null, error: `URL not allowed (${check.reason}).`, code: check.reason === "private" ? "blocked" : "url" });
  }
  const url = check.url;
  const client = url.protocol === "https:" ? https : http;
  const body = init.body === undefined ? undefined : JSON.stringify(init.body);
  const timeoutMs = init.timeoutMs ?? TIMEOUT_MS;

  return new Promise((resolve) => {
    let settled = false;
    const done = (r: JsonResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const req = client.request(
      url,
      {
        method: init.method ?? "GET",
        lookup: guardedLookup(allowPrivate),
        headers: {
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}),
          ...init.headers,
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const type = String(res.headers["content-type"] ?? "");
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > init.maxBytes) {
            done({ status, json: null, error: "The answer is too large.", code: "tooLarge" });
            res.destroy();
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          // Redirects are not followed, and an HTML page is not an API answer.
          if (!/\bjson\b/i.test(type)) return done({ status, json: null, error: `HTTP ${status}, not JSON.`, code: "notJson" });
          try {
            done({ status, json: JSON.parse(Buffer.concat(chunks).toString("utf8")), error: null, code: null });
          } catch {
            done({ status, json: null, error: `HTTP ${status}, unreadable JSON.`, code: "notJson" });
          }
        });
        res.on("error", (err) => done({ status, json: null, error: err.message.slice(0, 300), code: "network" }));
      }
    );
    const timer = setTimeout(() => {
      done({ status: null, json: null, error: `Timed out after ${Math.round(timeoutMs / 1000)} seconds.`, code: "timeout" });
      req.destroy();
    }, timeoutMs);
    req.on("error", (err) => {
      const blocked = (err as NodeJS.ErrnoException).code === "EBLOCKED";
      done({ status: null, json: null, error: err.message.slice(0, 300), code: blocked ? "blocked" : "network" });
    });
    req.end(body);
  });
}

export interface BytesResult {
  status: number | null;
  /** The body of a 200 answer, else null. */
  bytes: Buffer | null;
  error: string | null;
  code: "blocked" | "url" | "timeout" | "network" | "tooLarge" | null;
}

/**
 * GETs a file from an address a user typed in (files in the PLANKA import),
 * with the same guard as requestJson: http(s) only, public addresses only
 * (unless WEBHOOK_ALLOW_PRIVATE=1), no redirects. The body is kept only for a
 * 200 answer and only up to `maxBytes`. Never throws.
 */
export function requestBytes(
  rawUrl: string,
  init: { headers?: Record<string, string>; maxBytes: number; timeoutMs?: number }
): Promise<BytesResult> {
  const allowPrivate = allowPrivateTargets();
  const check = checkWebhookUrl(rawUrl, allowPrivate);
  if (!check.ok) {
    return Promise.resolve({ status: null, bytes: null, error: `URL not allowed (${check.reason}).`, code: check.reason === "private" ? "blocked" : "url" });
  }
  const url = check.url;
  const client = url.protocol === "https:" ? https : http;
  const timeoutMs = init.timeoutMs ?? TIMEOUT_MS;

  return new Promise((resolve) => {
    let settled = false;
    const done = (r: BytesResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const req = client.request(url, { method: "GET", lookup: guardedLookup(allowPrivate), headers: { ...init.headers } }, (res) => {
      const status = res.statusCode ?? 0;
      if (status !== 200) {
        res.resume();
        res.on("end", () => done({ status, bytes: null, error: `HTTP ${status}`, code: null }));
        return;
      }
      const declared = Number(res.headers["content-length"]);
      if (Number.isFinite(declared) && declared > init.maxBytes) {
        done({ status, bytes: null, error: "The file is too large.", code: "tooLarge" });
        res.destroy();
        req.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("data", (chunk: Buffer) => {
        total += chunk.byteLength;
        if (total > init.maxBytes) {
          done({ status, bytes: null, error: "The file is too large.", code: "tooLarge" });
          res.destroy();
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => done({ status, bytes: Buffer.concat(chunks), error: null, code: null }));
      res.on("error", (err) => done({ status, bytes: null, error: err.message.slice(0, 300), code: "network" }));
    });
    const timer = setTimeout(() => {
      done({ status: null, bytes: null, error: `Timed out after ${Math.round(timeoutMs / 1000)} seconds.`, code: "timeout" });
      req.destroy();
    }, timeoutMs);
    req.on("error", (err) => {
      const blocked = (err as NodeJS.ErrnoException).code === "EBLOCKED";
      done({ status: null, bytes: null, error: err.message.slice(0, 300), code: blocked ? "blocked" : "network" });
    });
    req.end();
  });
}
