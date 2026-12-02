import { afterEach, describe, expect, it } from "vitest";
import { buildCalendar, escapeText, foldLine, formatDate, formatDateTime, type IcalEvent } from "@/lib/ical";
import {
  feedTokenMatches,
  feedTokenPrefix,
  feedUrls,
  generateFeedToken,
  hashFeedToken,
  isFeedTokenFormat,
  parseFeedToken,
} from "@/lib/calendar-feeds";

const octets = (s: string) => new TextEncoder().encode(s).length;
/** Undoes RFC 5545 folding: CRLF followed by one space or tab. */
const unfold = (s: string) => s.replace(/\r\n[ \t]/g, "");

const event = (over: Partial<IcalEvent> = {}): IcalEvent => ({
  uid: "card-abc@kanbun.example",
  summary: "Ship it",
  start: new Date("2026-12-03T00:00:00.000Z"),
  allDay: true,
  updatedAt: new Date("2026-12-01T10:20:30.000Z"),
  ...over,
});

describe("escapeText", () => {
  it("escapes backslash, semicolon, comma and line breaks", () => {
    expect(escapeText("a\\b;c,d\ne")).toBe("a\\\\b\\;c\\,d\\ne");
  });

  it("normalizes CRLF and CR to one escaped line break", () => {
    expect(escapeText("one\r\ntwo\rthree")).toBe("one\\ntwo\\nthree");
  });

  it("drops control characters but keeps tabs and non-ASCII text", () => {
    expect(escapeText("a\u0000b\u0007c\td\u007fé🎉")).toBe("abc\tdé🎉");
  });

  it("does not escape colons or double quotes in TEXT", () => {
    expect(escapeText('Re: "x"')).toBe('Re: "x"');
  });
});

describe("foldLine", () => {
  it("leaves lines of 75 octets alone", () => {
    const line = "X".repeat(75);
    expect(foldLine(line)).toBe(line);
  });

  it("folds longer lines to 75 octets with CRLF and a space", () => {
    const line = "SUMMARY:" + "a".repeat(200);
    const folded = foldLine(line);
    const parts = folded.split("\r\n");
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(octets(p)).toBeLessThanOrEqual(75);
    for (const p of parts.slice(1)) expect(p.startsWith(" ")).toBe(true);
    expect(unfold(folded)).toBe(line);
  });

  it("never splits a multi-byte character or an emoji", () => {
    const line = "SUMMARY:" + "ž".repeat(60) + "🎉".repeat(30) + "日本語".repeat(20);
    const folded = foldLine(line);
    for (const p of folded.split("\r\n")) {
      expect(octets(p)).toBeLessThanOrEqual(75);
      // A broken sequence would not survive a UTF-8 round trip.
      expect(new TextDecoder("utf-8", { fatal: true }).decode(new TextEncoder().encode(p))).toBe(p);
      expect(p).not.toMatch(/[\uD800-\uDBFF]$/);
    }
    expect(unfold(folded)).toBe(line);
  });
});

describe("dates", () => {
  const originalTz = process.env.TZ;
  afterEach(() => {
    process.env.TZ = originalTz;
  });

  it("formats DATE and UTC DATE-TIME values", () => {
    const d = new Date("2026-03-04T05:06:07.000Z");
    expect(formatDate(d)).toBe("20260304");
    expect(formatDateTime(d)).toBe("20260304T050607Z");
  });

  it("puts an all-day event on the UTC date even when the value has a time", () => {
    const cal = buildCalendar({ prodId: "-//T//EN", name: "T", events: [event({ start: new Date("2026-12-03T23:30:00.000Z") })] });
    expect(cal).toContain("DTSTART;VALUE=DATE:20261203\r\n");
    expect(cal).toContain("DTEND;VALUE=DATE:20261204\r\n");
  });

  it("gives the same output whatever the server's time zone", () => {
    const cal = () =>
      buildCalendar({
        prodId: "-//Test//EN",
        name: "T",
        events: [event(), event({ uid: "t", allDay: false, start: new Date("2026-12-03T23:30:00.000Z") })],
      });
    const outputs = ["UTC", "America/Los_Angeles", "Pacific/Kiritimati", "Asia/Kolkata"].map((tz) => {
      process.env.TZ = tz;
      return cal();
    });
    for (const o of outputs) expect(o).toBe(outputs[0]);
    expect(outputs[0]).toContain("DTSTART;VALUE=DATE:20261203\r\n");
    expect(outputs[0]).toContain("DTSTART:20261203T233000Z\r\n");
  });
});

describe("buildCalendar", () => {
  const cal = buildCalendar({
    prodId: "-//Kanbun//Kanbun 1.6.0//EN",
    name: "Kanbun: Web, App",
    refreshMinutes: 60,
    events: [
      event({
        description: "Board: Web\nColumn: Doing\n\nhttps://kanbun.example/tasks/b/cards/abc",
        url: "https://kanbun.example/tasks/b/cards/abc",
        createdAt: new Date("2026-11-01T08:00:00.000Z"),
        categories: ["Bug", "a,b"],
      }),
      event({ uid: "card-def@kanbun.example", summary: "Call; maybe", allDay: false, start: new Date("2026-12-05T14:30:00.000Z") }),
    ],
  });
  const lines = unfold(cal).split("\r\n");

  it("uses CRLF everywhere and ends with a line break", () => {
    expect(cal.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(cal.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    for (const physical of cal.split("\r\n")) expect(octets(physical)).toBeLessThanOrEqual(75);
  });

  it("has the required calendar properties", () => {
    expect(lines.slice(0, 5)).toEqual([
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Kanbun//Kanbun 1.6.0//EN",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
    ]);
    expect(lines).toContain("X-WR-CALNAME:Kanbun: Web\\, App");
    expect(lines).toContain("REFRESH-INTERVAL;VALUE=DURATION:PT60M");
    expect(lines).toContain("X-PUBLISHED-TTL:PT60M");
    expect(lines.filter((l) => l === "BEGIN:VEVENT")).toHaveLength(2);
    expect(lines.filter((l) => l === "END:VEVENT")).toHaveLength(2);
  });

  it("writes an all-day deadline as a DATE with an exclusive DTEND", () => {
    expect(lines).toContain("DTSTART;VALUE=DATE:20261203");
    expect(lines).toContain("DTEND;VALUE=DATE:20261204");
  });

  it("writes a timed deadline in UTC without DTEND", () => {
    const start = lines.indexOf("UID:card-def@kanbun.example");
    const end = lines.indexOf("END:VEVENT", start);
    const ev = lines.slice(start, end);
    expect(ev).toContain("DTSTART:20261205T143000Z");
    expect(ev.some((l) => l.startsWith("DTEND"))).toBe(false);
    expect(ev).toContain("SUMMARY:Call\\; maybe");
  });

  it("has a stable UID, DTSTAMP and LAST-MODIFIED from the card", () => {
    expect(lines).toContain("UID:card-abc@kanbun.example");
    expect(lines).toContain("DTSTAMP:20261201T102030Z");
    expect(lines).toContain("LAST-MODIFIED:20261201T102030Z");
    expect(lines).toContain("CREATED:20261101T080000Z");
    expect(lines).toContain("TRANSP:TRANSPARENT");
  });

  it("escapes the description and categories but not the URL", () => {
    expect(lines).toContain("DESCRIPTION:Board: Web\\nColumn: Doing\\n\\nhttps://kanbun.example/tasks/b/cards/abc");
    expect(lines).toContain("URL;VALUE=URI:https://kanbun.example/tasks/b/cards/abc");
    expect(lines).toContain("CATEGORIES:Bug,a\\,b");
  });

  it("is the same for the same input", () => {
    const again = buildCalendar({
      prodId: "-//Kanbun//Kanbun 1.6.0//EN",
      name: "x",
      events: [event()],
    });
    expect(again).toBe(buildCalendar({ prodId: "-//Kanbun//Kanbun 1.6.0//EN", name: "x", events: [event()] }));
  });
});

describe("feed tokens", () => {
  it("generates kcal_ tokens of 64 hex characters", () => {
    const a = generateFeedToken();
    const b = generateFeedToken();
    expect(isFeedTokenFormat(a)).toBe(true);
    expect(a).not.toBe(b);
    expect(feedTokenPrefix(a)).toBe(a.slice(0, 11));
  });

  it("parses the path segment with or without .ics", () => {
    const token = generateFeedToken();
    expect(parseFeedToken(`${token}.ics`)).toBe(token);
    expect(parseFeedToken(`${token}.ICS`)).toBe(token);
    expect(parseFeedToken(token)).toBe(token);
    expect(parseFeedToken(`${token}x.ics`)).toBeNull();
    expect(parseFeedToken("kbn_" + "a".repeat(64))).toBeNull();
    expect(parseFeedToken("%E0%A4%A")).toBeNull();
    expect(parseFeedToken("")).toBeNull();
  });

  it("matches only the token's own hash", () => {
    const token = generateFeedToken();
    expect(feedTokenMatches(token, hashFeedToken(token))).toBe(true);
    expect(feedTokenMatches(generateFeedToken(), hashFeedToken(token))).toBe(false);
    expect(feedTokenMatches(token, "")).toBe(false);
    expect(feedTokenMatches(token, "abcd")).toBe(false);
  });

  it("builds https and webcal URLs", () => {
    expect(feedUrls("https://kanbun.example/", "kcal_x")).toEqual({
      https: "https://kanbun.example/api/calendar/kcal_x.ics",
      webcal: "webcal://kanbun.example/api/calendar/kcal_x.ics",
    });
    expect(feedUrls("http://localhost:3000", "kcal_x").webcal).toBe("webcal://localhost:3000/api/calendar/kcal_x.ics");
  });
});
