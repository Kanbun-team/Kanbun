// POST /api/inbound/email/<provider>: where a mail service (Postmark, Mailgun,
// Amazon SES through SNS) or a mail server of your own delivers the mail for
// INBOUND_EMAIL_DOMAIN (docs/EMAIL_TO_CARD.md). There is no session: the
// service proves itself with the instance's inbound secret (HTTP Basic
// password or bearer token), or, for Mailgun, with its signature.
//
// The status code is the answer the services act on: 200 means taken (also
// when no board has the address, so a probe learns nothing), 429, 500 and 503
// mean "deliver again later", and a message that can never be read gets the
// code that stops that service's retries.

import { maxMessageBytes } from "@/lib/email-to-card";
import {
  authorizationSecret,
  inboundConfig,
  isInboundProvider,
  mailgunSignatureValid,
  parsePostmark,
  parseSesNotification,
  secretMatches,
  snsConfirmUrl,
  type InboundConfig,
  type InboundProvider,
  type PostmarkMail,
} from "@/lib/inbound-email";
import { clientIp } from "@/lib/rate-limit";
import { counterStore } from "@/lib/rate-limit-store";
import { maxAttachmentBytes } from "@/server/attachment-storage";
import { parseMessage, type ParsedMessage } from "@/server/email-to-card";
import { InboundRetry, deliverInbound, type InboundResult } from "@/server/inbound-email";

const AUTH_WINDOW_MS = 15 * 60_000;
/** Wrong secrets or signatures per client address per 15 minutes. */
const AUTH_FAILURES_PER_WINDOW = 30;

function reply(status: number, body: object, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

/** Stops the retries: Postmark knows 403 for that, Mailgun 406; SNS takes any 4xx. */
function refuse(provider: InboundProvider, error: string): Response {
  const status = provider === "postmark" ? 403 : provider === "mailgun-mime" ? 406 : 422;
  console.warn(`[inbound-email] ${provider}: ${error}`);
  return reply(status, { error });
}

/** The body, or null when it is larger than `max` bytes. */
async function readBody(req: Request, max: number): Promise<Buffer | null> {
  if (Number(req.headers.get("content-length") ?? 0) > max) return null;
  const reader = req.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

interface Delivery {
  mail: ParsedMessage;
  recipients: string[];
  source: Buffer | string;
}

async function fromRaw(raw: Buffer, recipients: string[]): Promise<Delivery> {
  const mail = await parseMessage(raw);
  return { mail, recipients: [...recipients, ...(mail.recipients ?? [])], source: raw };
}

async function fromPostmark(p: PostmarkMail): Promise<Delivery> {
  let text = p.text;
  if (!text && p.html) {
    // The same HTML-to-text conversion as for mail read over IMAP.
    const body = Buffer.from(p.html, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");
    text = (await parseMessage(Buffer.from(`Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${body}`))).text ?? "";
  }
  return {
    mail: {
      messageId: p.messageId,
      subject: p.subject,
      from: p.from ? { value: [p.from] } : undefined,
      text,
      attachments: p.attachments.map((a) => ({ ...a, size: a.content.length })),
    },
    recipients: p.recipients,
    source: p.messageId ?? "",
  };
}

const sum = (r: InboundResult) => ({ created: r.created, duplicate: r.duplicate, ignored: r.ignored });
const NOTHING = { created: 0, duplicate: 0, ignored: 0 };

async function authFailure(ip: string): Promise<Response> {
  await counterStore().increment(`inbound-auth:${ip}`, AUTH_WINDOW_MS);
  return reply(401, { error: "Wrong credentials." }, { "WWW-Authenticate": 'Basic realm="Kanbun inbound email"' });
}

async function take(provider: InboundProvider, req: Request, config: InboundConfig): Promise<Response> {
  const ip = clientIp(req.headers);
  if ((await counterStore().get(`inbound-auth:${ip}`)) >= AUTH_FAILURES_PER_WINDOW) {
    return reply(429, { error: "Too many failed attempts." }, { "Retry-After": String(AUTH_WINDOW_MS / 1000) });
  }

  const given = authorizationSecret(req.headers.get("authorization"));
  const authorized = given !== null && secretMatches(given, config.secret);
  const bySignature = provider === "mailgun-mime" && !!config.mailgunKey;
  if (given !== null && !authorized) return authFailure(ip);
  if (!authorized && !bySignature) {
    // SNS asks without credentials first and sends them after this challenge,
    // so it is not counted as a failed attempt.
    return reply(401, { error: "Credentials required." }, { "WWW-Authenticate": 'Basic realm="Kanbun inbound email"' });
  }

  const limit = maxMessageBytes(maxAttachmentBytes());
  // Form and JSON encodings make a message larger than its source.
  const body = await readBody(req, provider === "raw" ? limit : limit * 3);
  if (!body) return refuse(provider, "The message is too large.");

  let delivery: Delivery;
  try {
    if (provider === "raw") {
      delivery = await fromRaw(body, new URL(req.url).searchParams.getAll("recipient"));
    } else if (provider === "mailgun-mime") {
      const form = await new Response(new Uint8Array(body), {
        headers: { "content-type": req.headers.get("content-type") ?? "" },
      }).formData();
      const field = (name: string) => {
        const v = form.get(name);
        return typeof v === "string" ? v : "";
      };
      const signed = () =>
        mailgunSignatureValid(
          { timestamp: field("timestamp"), token: field("token"), signature: field("signature") },
          config.mailgunKey!
        );
      if (!authorized && !signed()) return authFailure(ip);
      if (!field("body-mime")) return refuse(provider, "No body-mime field: the route URL must end in mailgun-mime.");
      delivery = await fromRaw(Buffer.from(field("body-mime"), "utf8"), field("recipient").split(","));
    } else if (provider === "postmark") {
      const mail = parsePostmark(JSON.parse(body.toString("utf8")));
      if (!mail) return refuse(provider, "Not a Postmark inbound message.");
      delivery = await fromPostmark(mail);
    } else {
      let value = JSON.parse(body.toString("utf8"));
      if (value?.Type === "SubscriptionConfirmation") return confirmSubscription(value.SubscribeURL);
      if (value?.Type === "Notification") value = JSON.parse(value.Message);
      const message = parseSesNotification(value);
      if (message.kind === "virus") console.warn("[inbound-email] ses: dropped a message that failed the virus scan");
      if (message.kind !== "message") return reply(200, NOTHING);
      delivery = await fromRaw(message.raw, message.recipients);
    }
  } catch (err) {
    return refuse(provider, `The message can not be read: ${err instanceof Error ? err.message : String(err)}`);
  }

  return reply(200, sum(await deliverInbound(delivery.mail, delivery.recipients, delivery.source, config.domain)));
}

async function confirmSubscription(subscribeUrl: unknown): Promise<Response> {
  const url = snsConfirmUrl(subscribeUrl);
  if (!url) return reply(422, { error: "Not an Amazon SNS confirmation address." });
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return reply(503, { error: "The subscription could not be confirmed." });
  console.log("[inbound-email] ses: confirmed the SNS subscription");
  return reply(200, { confirmed: true });
}

export async function handleInboundEmail(provider: string, req: Request): Promise<Response> {
  const config = inboundConfig();
  if (!config || !isInboundProvider(provider)) return reply(404, { error: "Not found." });
  try {
    return await take(provider, req, config);
  } catch (err) {
    if (err instanceof InboundRetry) return reply(err.status, { error: err.message });
    console.error("[inbound-email]", provider, err);
    return reply(500, { error: "The message was not taken; deliver it again." });
  }
}
