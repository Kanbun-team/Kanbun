import { describe, expect, it } from "vitest";
import {
  durationInput,
  formatDuration,
  formatElapsed,
  parseDuration,
  summarizeTime,
  timePill,
  timerMinutes,
  TIMER_MAX_MINUTES,
} from "@/lib/time-tracking";
import { formatActivity } from "@/lib/activity";
import { guessMapping, parseCsvDuration, planCsvImport, KANBUN_CSV_HEADERS } from "@/lib/transfer/csv-import";
import { sortRows, type ListRow } from "@/lib/board-views";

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

describe("summarizeTime", () => {
  it("totals cards with time or an estimate, by column, and counts the ones over", () => {
    const summary = summarizeTime([
      { columnId: "a", spent: 90, estimate: 60 },
      { columnId: "a", spent: 0, estimate: 30 },
      { columnId: "b", spent: 15, estimate: null },
      { columnId: "b", spent: 0, estimate: null },
    ]);
    expect(summary).toMatchObject({ spent: 105, estimate: 90, cards: 3, over: 1 });
    expect([...summary.byColumn]).toEqual([
      ["a", { spent: 90, estimate: 90 }],
      ["b", { spent: 15, estimate: 0 }],
    ]);
  });
});

describe("list view sorting by time", () => {
  it("orders by time spent and keeps cards without time last", () => {
    const row = (id: string, position: number, time?: { spent: number; estimate: number | null }) =>
      ({ card: { id, position, time }, columnName: "To do", columnIndex: 0 }) as unknown as ListRow;
    const rows = [row("none", 0), row("long", 1, { spent: 120, estimate: null }), row("planned", 2, { spent: 0, estimate: 60 })];
    expect(sortRows(rows, "time", "ascending", "en").map((r) => r.card.id)).toEqual(["planned", "long", "none"]);
    expect(sortRows(rows, "time", "descending", "en").map((r) => r.card.id)).toEqual(["long", "planned", "none"]);
  });
});

describe("time columns in the CSV import", () => {
  it("reads minutes and written durations, and refuses the rest", () => {
    expect(["90", "1h 30m", "", "0", "soon", "99999999"].map(parseCsvDuration)).toEqual([90, 90, null, null, "bad", "bad"]);
    const headers = ["title", "estimate_minutes", "Time spent"];
    const plan = planCsvImport(
      [
        ["A", "2h", "45"],
        ["B", "later", ""],
      ],
      guessMapping(headers),
      { columns: ["To do"], tags: [], members: [] }
    );
    expect(plan.cards.map((c) => [c.estimateMinutes, c.spentMinutes])).toEqual([
      [120, 45],
      [null, 0],
    ]);
    expect(plan.warnings).toEqual([{ line: 3, kind: "badDuration", value: "later" }]);
  });

  it("leaves a column named like a custom field to that field", () => {
    expect(guessMapping(["title", "Time spent"], ["time spent"]).spent).toBeNull();
    // An older Kanbun export: everything after "archived" is a custom field.
    const old = [...KANBUN_CSV_HEADERS, "Time spent", "Estimated time"];
    expect(guessMapping(old)).toMatchObject({ estimate: null, spent: null });
  });
});
