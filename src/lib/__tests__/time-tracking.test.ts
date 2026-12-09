import { describe, expect, it } from "vitest";
import {
  durationInput,
  formatDuration,
  formatElapsed,
  parseDuration,
  timePill,
  timerMinutes,
  TIMER_MAX_MINUTES,
} from "@/lib/time-tracking";
import { formatActivity } from "@/lib/activity";

// Time tracking helpers (docs/TIME_TRACKING.md): what people can type, how
// minutes read in the card panel and on the card face, and the timer's
// rounding.

describe("parseDuration", () => {
  it.each([
    ["90", 90],
    ["0", 0],
    ["1:30", 90],
    ["0:05", 5],
    ["1h 30m", 90],
    ["1h30", 90],
    ["1H 30M", 90],
    ["2h", 120],
    ["2 hours", 120],
    ["45m", 45],
    ["45 min", 45],
    ["45 minutes", 45],
    ["1.5h", 90],
    ["1,5h", 90],
    ["0.25h", 15],
    ["  3h  ", 180],
  ])("reads %j as %i minutes", (input, minutes) => {
    expect(parseDuration(input)).toBe(minutes);
  });

  it.each(["", "abc", "1:75", "-5", "1.5h 10m", "1h -5m", "h", "1d", "1:30:00", "12345678"])("refuses %j", (input) => {
    expect(parseDuration(input)).toBeNull();
  });
});

describe("formatting", () => {
  it("formats minutes as hours and minutes in the locale's units", () => {
    expect(formatDuration(0, "en")).toBe("0m");
    expect(formatDuration(45, "en")).toBe("45m");
    expect(formatDuration(120, "en")).toBe("2h");
    expect(formatDuration(90, "en")).toBe("1h 30m");
    expect(formatDuration(90, "de")).toBe("1h 30 Min.");
  });

  it("writes minutes back in the format the input reads", () => {
    expect(durationInput(null)).toBe("");
    expect(durationInput(90)).toBe("1:30");
    expect(durationInput(5)).toBe("0:05");
    expect(parseDuration(durationInput(605))).toBe(605);
  });

  it("shows the running timer as m:ss or h:mm:ss", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(65_000)).toBe("1:05");
    expect(formatElapsed(3_909_000)).toBe("1:05:09");
    expect(formatElapsed(-5)).toBe("0:00");
  });
});

describe("timerMinutes", () => {
  const start = new Date("2026-12-09T10:00:00Z");
  const after = (ms: number) => new Date(start.getTime() + ms);

  it("rounds to the nearest minute, at least one", () => {
    expect(timerMinutes(start, after(5_000))).toBe(1);
    expect(timerMinutes(start, after(89_000))).toBe(1);
    expect(timerMinutes(start, after(91_000))).toBe(2);
    expect(timerMinutes(start, after(90 * 60_000))).toBe(90);
  });

  it("caps a forgotten timer at a day and ignores a clock that went back", () => {
    expect(timerMinutes(start, after(3 * 24 * 3600_000))).toBe(TIMER_MAX_MINUTES);
    expect(timerMinutes(start, after(-60_000))).toBe(1);
  });
});

describe("timePill", () => {
  it("shows nothing without time or an estimate", () => {
    expect(timePill(undefined, "en")).toBeNull();
    expect(timePill({ spent: 0, estimate: null }, "en")).toBeNull();
  });

  it("shows time spent, against the estimate when there is one", () => {
    expect(timePill({ spent: 90, estimate: null }, "en")).toEqual({ text: "1h 30m", over: false });
    expect(timePill({ spent: 0, estimate: 240 }, "en")).toEqual({ text: "0m / 4h", over: false });
    expect(timePill({ spent: 240, estimate: 240 }, "en")).toEqual({ text: "4h / 4h", over: false });
    expect(timePill({ spent: 250, estimate: 240 }, "en")).toEqual({ text: "4h 10m / 4h", over: true });
  });
});

describe("card history", () => {
  it("describes estimate and time entries", () => {
    expect(formatActivity("estimate", { to: 240 }, "Ana", "en")).toBe("Ana set the estimate to 4h");
    expect(formatActivity("estimate", { to: null }, "Ana", "en")).toBe("Ana cleared the estimate");
    expect(formatActivity("timeLogged", { minutes: 90 }, "Ana", "en")).toBe("Ana logged 1h 30m");
    expect(formatActivity("timeLogged", { minutes: 5, timer: true }, "Ana", "en")).toBe("Ana logged 5m with the timer");
    expect(formatActivity("timeRemoved", { minutes: 30, name: "Ben" }, "Ana", "en")).toBe("Ana removed 30m logged by Ben");
    expect(formatActivity("timeRemoved", { minutes: 30, name: "" }, "Ana", "en")).toBe("Ana removed 30m of logged time");
  });
});
