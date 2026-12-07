import { describe, expect, it } from "vitest";
import {
  DESCRIPTION_MAX,
  MAX_BACKOFF_MS,
  NO_SUBJECT,
  POLL_INTERVAL_MS,
  TITLE_MAX,
  checkMailHost,
  errorText,
  mailBody,
  mailTitle,
  mailToCard,
  messageKey,
  nextCheckAt,
  senderOf,
} from "@/lib/email-to-card";
import { describeActivity, isSystemActivity } from "@/lib/activity";
import { renderMarkdownToHtml as renderMarkdown } from "@/lib/markdown";

describe("message -> card", () => {
  it("uses the subject as title and the text as description, with the sender first", () => {
    const card = mailToCard({
      subject: "Printer on floor 2 is jammed",
      from: { name: "Ada Lovelace", address: "ada@example.com" },
      text: "Hi,\r\n\r\nit jams on every page.\r\n\r\n\r\n\r\nThanks\r\n",
    });
    expect(card.title).toBe("Printer on floor 2 is jammed");
    expect(card.sender).toBe("Ada Lovelace <ada@example.com>");
    expect(card.description).toBe("**From:** Ada Lovelace \\<ada@example.com\\>\n\nHi,\n\nit jams on every page.\n\nThanks");
  });

  it("falls back to (no subject) and keeps titles on one line within the limit", () => {
    expect(mailTitle(undefined)).toBe(NO_SUBJECT);
    expect(mailTitle("   \t ")).toBe(NO_SUBJECT);
    expect(mailTitle("Line one\r\n  line two")).toBe("Line one line two");
    const long = mailTitle("x".repeat(500));
    expect(long.length).toBe(TITLE_MAX);
    expect(long.endsWith("…")).toBe(true);
  });

  it("drops control and bidi override characters", () => {
    expect(mailTitle("Invoice‮ fdp.exe")).toBe("Invoice fdp.exe");
    expect(mailBody("a\u0000b\u0007c")).toBe("abc");
  });

  it("has no description for an empty message without a sender", () => {
    expect(mailToCard({ subject: "", text: "" })).toEqual({ title: NO_SUBJECT, description: null, sender: null });
  });

  it("lists attachments that were not kept", () => {
    const card = mailToCard({ subject: "s", text: "body" }, ["video.mp4 (too large)"]);
    expect(card.description).toBe("body\n\n**Attachments not kept:** video.mp4 \\(too large\\)");
  });

  it("shortens very long bodies to the description limit", () => {
    const card = mailToCard({ subject: "s", text: "word ".repeat(10_000) });
    expect(card.description!.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    expect(card.description!.endsWith("(Message shortened.)")).toBe(true);
  });

  it("produces Markdown that renders no markup from the mail", () => {
    const card = mailToCard({
      subject: "<img src=x onerror=alert(1)>",
      from: { name: "<script>", address: "evil@example.com" },
      text: '<script>alert(1)</script> [click](javascript:alert(1)) <a href="https://e.com">x</a>',
    });
    const html = renderMarkdown(card.description!);
    expect(html).not.toMatch(/<script|<a href="javascript|<img/i);
    expect(html).toContain("&lt;script&gt;");
  });

  it("names the sender by address when there is no display name", () => {
    expect(senderOf({ address: "a@x.org" })).toBe("a@x.org");
    expect(senderOf({ name: "a@x.org", address: "a@x.org" })).toBe("a@x.org");
    expect(senderOf(null)).toBeNull();
  });
});

describe("messageKey (dedupe)", () => {
  it("normalises the Message-ID: brackets and the case of the domain", () => {
    expect(messageKey("<Abc.123@Mail.Example.COM>", "")).toBe("mid:Abc.123@mail.example.com");
    expect(messageKey("Abc.123@mail.example.com", "other source")).toBe(messageKey("<Abc.123@MAIL.example.com>", ""));
  });

  it("hashes the raw source when there is no usable Message-ID", () => {
    const a = messageKey(null, Buffer.from("Subject: x\r\n\r\nbody"));
    expect(a).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(messageKey("", Buffer.from("Subject: x\r\n\r\nbody"))).toBe(a);
    expect(messageKey("has spaces in it", Buffer.from("Subject: x\r\n\r\nbody"))).toBe(a);
    expect(messageKey(null, Buffer.from("Subject: y\r\n\r\nbody"))).not.toBe(a);
  });
});

describe("checkMailHost (SSRF)", () => {
  it("accepts public names and addresses", () => {
    expect(checkMailHost("imap.Example.com.")).toEqual({ ok: true, host: "imap.example.com" });
    expect(checkMailHost("8.8.8.8")).toEqual({ ok: true, host: "8.8.8.8" });
  });

  it("refuses private, loopback and link-local targets unless allowed", () => {
    for (const host of ["127.0.0.1", "10.0.0.5", "192.168.1.1", "169.254.169.254", "[::1]", "localhost", "mail.localhost", "::ffff:127.0.0.1"]) {
      expect(checkMailHost(host)).toEqual({ ok: false, reason: "private" });
    }
    expect(checkMailHost("127.0.0.1", true)).toEqual({ ok: true, host: "127.0.0.1" });
  });

  it("refuses things that are not host names", () => {
    for (const host of ["", "imap://x.org", "x.org:993", "a b.org", "-x.org", "x".repeat(300)]) {
      expect(checkMailHost(host).ok).toBe(false);
    }
  });
});

describe("failure backoff", () => {
  const at = new Date("2026-12-07T10:00:00Z");
  it("checks a healthy mailbox every interval and backs off after failures", () => {
    expect(nextCheckAt(null, 0)).toBe(0);
    expect(nextCheckAt(at, 0)).toBe(at.getTime() + POLL_INTERVAL_MS);
    expect(nextCheckAt(at, 1)).toBe(at.getTime() + POLL_INTERVAL_MS);
    expect(nextCheckAt(at, 3)).toBe(at.getTime() + 4 * POLL_INTERVAL_MS);
    expect(nextCheckAt(at, 9)).toBe(at.getTime() + MAX_BACKOFF_MS);
  });
});

describe("errorText", () => {
  it("never repeats the password", () => {
    expect(errorText(new Error("LOGIN user hunter2 rejected"), ["hunter2"])).toBe("LOGIN user *** rejected");
  });
  it("explains failed sign-ins and keeps error codes", () => {
    expect(errorText({ authenticationFailed: true, message: "Command failed" })).toMatch(/^Sign-in failed/);
    expect(errorText(Object.assign(new Error("connect failed"), { code: "ECONNREFUSED" }))).toBe("connect failed (ECONNREFUSED)");
  });
});

describe("card history", () => {
  it("describes a card made from an email without an actor", () => {
    expect(describeActivity("createdByEmail", { column: "Inbox", from: "ada@example.com" }, "en")).toEqual([
      "",
      " Created in Inbox from an email sent by ada@example.com",
    ]);
    expect(describeActivity("createdByEmail", { column: "Inbox" }, "en")[1]).toBe(" Created in Inbox from an email");
    expect(isSystemActivity("createdByEmail", {})).toBe(true);
    expect(isSystemActivity("created", {})).toBe(false);
  });
});
