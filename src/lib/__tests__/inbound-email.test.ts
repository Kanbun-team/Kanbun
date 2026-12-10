import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  authorizationSecret,
  decodeSesContent,
  generateInboundToken,
  inboundConfig,
  mailgunSignatureValid,
  parsePostmark,
  parseSesNotification,
  recipientTokens,
  secretMatches,
  snsConfirmUrl,
  tokenFromAddress,
} from "@/lib/inbound-email";

const SECRET = "a".repeat(24);
const TOKEN = "card-abcdefghij234567abcd";

describe("inbound email configuration", () => {
  it("is on only with a mail domain and a long secret", () => {
    expect(inboundConfig({ INBOUND_EMAIL_DOMAIN: " @In.Example.COM. ", INBOUND_EMAIL_SECRET: SECRET })).toEqual({
      domain: "in.example.com",
      secret: SECRET,
      mailgunKey: null,
    });
    expect(inboundConfig({})).toBeNull();
    expect(inboundConfig({ INBOUND_EMAIL_DOMAIN: "in.example.com" })).toBeNull();
    expect(inboundConfig({ INBOUND_EMAIL_DOMAIN: "in.example.com", INBOUND_EMAIL_SECRET: "short" })).toBeNull();
    for (const domain of ["localhost", "a b.com", "https://x.com", "1.2.3.4"]) {
      expect(inboundConfig({ INBOUND_EMAIL_DOMAIN: domain, INBOUND_EMAIL_SECRET: SECRET }), domain).toBeNull();
    }
  });
});

describe("addresses", () => {
  it("makes lower-case tokens that are found again in any usual spelling", () => {
    const token = generateInboundToken();
    expect(token).toMatch(/^card-[a-z2-7]{20}$/);
    expect(generateInboundToken()).not.toBe(token);
    for (const address of [
      `${token}@in.example.com`,
      `${token.toUpperCase()}@IN.Example.com`,
      `Support board <${token}+jira@in.example.com>`,
    ]) {
      expect(tokenFromAddress(address, "in.example.com"), address).toBe(token);
    }
    for (const address of [`${token}@other.example.com`, `${token}@in.example.com.evil.test`, "board@in.example.com", token]) {
      expect(tokenFromAddress(address, "in.example.com"), address).toBeNull();
    }
  });

  it("keeps each board once and at most five", () => {
    const tokens = Array.from({ length: 7 }, () => generateInboundToken());
    const list = [tokens[0], ...tokens].map((t) => `${t}@in.example.com`);
    expect(recipientTokens(list, "in.example.com")).toEqual(tokens.slice(0, 5));
  });
});

describe("authentication", () => {
  it("reads the secret from Basic or bearer credentials", () => {
    const basic = `Basic ${Buffer.from(`postmark:${SECRET}:x`).toString("base64")}`;
    expect(authorizationSecret(basic)).toBe(`${SECRET}:x`);
    expect(authorizationSecret(`Bearer ${SECRET}`)).toBe(SECRET);
    expect(authorizationSecret(null)).toBeNull();
    expect(authorizationSecret("Digest abc")).toBeNull();
    expect(secretMatches(SECRET, SECRET)).toBe(true);
    expect(secretMatches(`${SECRET}b`, SECRET)).toBe(false);
  });

  it("checks Mailgun's signature and its age", () => {
    const now = new Date("2026-12-10T12:00:00Z");
    const timestamp = String(now.getTime() / 1000);
    const token = "t".repeat(50);
    const signature = createHmac("sha256", "key").update(timestamp + token).digest("hex");
    expect(mailgunSignatureValid({ timestamp, token, signature }, "key", now)).toBe(true);
    expect(mailgunSignatureValid({ timestamp, token, signature }, "other", now)).toBe(false);
    expect(mailgunSignatureValid({ timestamp, token: "x", signature }, "key", now)).toBe(false);
    expect(mailgunSignatureValid({ timestamp, token, signature: "zz" }, "key", now)).toBe(false);
    expect(mailgunSignatureValid({ timestamp, token, signature }, "key", new Date("2026-12-12T00:00:00Z"))).toBe(false);
  });

  it("confirms SNS subscriptions at Amazon only", () => {
    const url = "https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&Token=1";
    expect(snsConfirmUrl(url)).toBe(url);
    for (const bad of [
      "http://sns.eu-west-1.amazonaws.com/",
      "https://sns.eu-west-1.amazonaws.com.evil.test/",
      "https://evil.test/?u=sns.eu-west-1.amazonaws.com",
      "https://sns.eu-west-1.amazonaws.com:8443/",
      "https://user@sns.eu-west-1.amazonaws.com/",
      "https://169.254.169.254/",
      "not a url",
      undefined,
    ]) {
      expect(snsConfirmUrl(bad), String(bad)).toBeNull();
    }
  });
});

describe("payloads", () => {
  it("reads SES content as text or Base64", () => {
    const raw = "Subject: Zażółć\r\n\r\nHi";
    expect(decodeSesContent(raw).toString()).toBe(raw);
    expect(decodeSesContent(Buffer.from(raw).toString("base64")).toString()).toBe(raw);
  });

  it("takes received SES messages, drops viruses and refuses ones without content", () => {
    const base = { notificationType: "Received", receipt: { recipients: ["a@x.test"] }, mail: { destination: ["b@x.test"] } };
    expect(parseSesNotification({ ...base, content: "A: b" })).toMatchObject({ kind: "message", recipients: ["a@x.test", "b@x.test"] });
    expect(parseSesNotification({ ...base, content: "A: b", receipt: { virusVerdict: { status: "FAIL" } } })).toEqual({ kind: "virus" });
    expect(parseSesNotification({ notificationType: "Bounce" })).toEqual({ kind: "ignore" });
    expect(() => parseSesNotification(base)).toThrow();
  });

  it("reads Postmark's inbound JSON", () => {
    const parsed = parsePostmark({
      From: "ada@example.com",
      FromFull: { Email: "ada@example.com", Name: "Ada" },
      MessageID: "pm-1",
      Subject: "Hi",
      TextBody: "Body",
      OriginalRecipient: `${TOKEN}@in.example.com`,
      CcFull: [{ Email: "cc@example.com" }],
      Headers: [{ Name: "Message-Id", Value: "<m@example.com>" }],
      Attachments: [{ Name: "a.txt", ContentType: "text/plain", Content: Buffer.from("hey").toString("base64") }],
    })!;
    expect(parsed).toMatchObject({
      messageId: "<m@example.com>",
      from: { name: "Ada", address: "ada@example.com" },
      recipients: [`${TOKEN}@in.example.com`, "cc@example.com"],
    });
    expect(parsed.attachments[0].content.toString()).toBe("hey");
    expect(parsePostmark({ hello: "world" })).toBeNull();
  });
});
