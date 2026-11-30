import { describe, expect, it } from "vitest";
import {
  AUTO_ARCHIVE_MAX_DAYS,
  autoArchiveDue,
  enteredColumnAt,
  parseAutoArchiveDays,
  type EntryEvent,
} from "@/lib/card-archive";
import { describeActivity, formatActivity, isAutoArchive } from "@/lib/activity";
import { computeInsights } from "@/lib/flow";
import { parseArchived } from "@/lib/transfer/csv-import";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 30, 12);

describe("auto-archive setting", () => {
  it("reads whole days in range, empty or off as null, anything else as invalid", () => {
    expect(parseAutoArchiveDays("30")).toBe(30);
    expect(parseAutoArchiveDays(" 7 ")).toBe(7);
    expect(parseAutoArchiveDays(14)).toBe(14);
    expect(parseAutoArchiveDays("1")).toBe(1);
    expect(parseAutoArchiveDays(String(AUTO_ARCHIVE_MAX_DAYS))).toBe(AUTO_ARCHIVE_MAX_DAYS);
    expect(parseAutoArchiveDays("")).toBeNull();
    expect(parseAutoArchiveDays(null)).toBeNull();
    expect(parseAutoArchiveDays(undefined)).toBeNull();
    expect(parseAutoArchiveDays("off")).toBeNull();
    for (const bad of ["0", "-3", "1.5", "366", "abc", "1e2", true]) expect(parseAutoArchiveDays(bad)).toBeUndefined();
  });
});

describe("when a card entered its column", () => {
  const moved = (daysAgo: number, toColumnId: string | null): EntryEvent => ({ type: "moved", at: NOW - daysAgo * DAY, toColumnId });

  it("takes the newest create or move into the column", () => {
    const events = [{ type: "created", at: NOW - 40 * DAY, toColumnId: "todo" }, moved(20, "done")];
    expect(enteredColumnAt("done", events, NOW)).toBe(NOW - 20 * DAY);
  });

  it("restarts the timer when the card left and came back", () => {
    const events = [moved(40, "done"), moved(30, "doing"), moved(3, "done")];
    expect(enteredColumnAt("done", events, NOW)).toBe(NOW - 3 * DAY);
  });

  it("accepts history from before v1.4 without column ids", () => {
    expect(enteredColumnAt("done", [moved(12, null)], NOW)).toBe(NOW - 12 * DAY);
  });

  it("falls back to updatedAt without history or when the newest entry points elsewhere", () => {
    expect(enteredColumnAt("done", [], NOW - 9 * DAY)).toBe(NOW - 9 * DAY);
    expect(enteredColumnAt("done", [moved(50, "todo")], NOW - 2 * DAY)).toBe(NOW - 2 * DAY);
  });

  it("restarts the timer after a restore from the archive", () => {
    const events = [moved(60, "done"), { type: "unarchived", at: NOW - DAY, toColumnId: "done" }];
    expect(enteredColumnAt("done", events, NOW)).toBe(NOW - DAY);
  });

  it("is due after the full number of days, not before", () => {
    expect(autoArchiveDue(NOW - 7 * DAY, 7, NOW)).toBe(true);
    expect(autoArchiveDue(NOW - 7 * DAY + 1000, 7, NOW)).toBe(false);
  });
});

describe("archive history entries", () => {
  it("describes archiving by hand, by the job and the restore", () => {
    expect(formatActivity("archived", { column: "Done" }, "Ada", "en")).toBe("Ada archived this card");
    expect(formatActivity("unarchived", { column: "Done" }, "Ada", "en")).toBe("Ada restored this card from the archive to Done");
    const auto = { column: "Done", auto: true, days: 14 };
    expect(isAutoArchive("archived", auto)).toBe(true);
    expect(isAutoArchive("archived", { column: "Done" })).toBe(false);
    expect(describeActivity("archived", auto, "en")[1].trim()).toBe("Archived automatically after 14 days in Done");
    expect(describeActivity("archived", { ...auto, days: 1 }, "en")[1].trim()).toBe("Archived automatically after 1 day in Done");
    expect(describeActivity("archived", auto, "pl")[1].trim()).toBe("Zarchiwizowano automatycznie po 14 dniach w kolumnie Done");
  });
});

describe("CSV archived column", () => {
  it("reads empty and no as on the board, a date or yes as archived", () => {
    expect(parseArchived("")).toEqual({ archived: false, on: null });
    expect(parseArchived("No")).toEqual({ archived: false, on: null });
    expect(parseArchived("không")).toEqual({ archived: false, on: null });
    expect(parseArchived("2026-11-02")).toEqual({ archived: true, on: "2026-11-02" });
    expect(parseArchived("yes")).toEqual({ archived: true, on: null });
    expect(parseArchived("x")).toEqual({ archived: true, on: null });
  });
});

describe("insights with archived cards", () => {
  it("keeps archived cards in the history but not in the aging work in progress", () => {
    const columns = [
      { id: "todo", name: "To do" },
      { id: "doing", name: "Doing" },
      { id: "done", name: "Done" },
    ];
    const cards = [
      { id: "a", columnId: "doing", createdAt: NOW - 10 * DAY },
      { id: "b", columnId: "doing", createdAt: NOW - 10 * DAY, archived: true },
      { id: "c", columnId: "done", createdAt: NOW - 10 * DAY, archived: true },
    ];
    const created = (cardId: string) => ({ cardId, at: NOW - 10 * DAY, created: true, from: null, to: { id: "todo", name: "To do" } });
    const move = (cardId: string, daysAgo: number, from: string, to: string) => ({
      cardId,
      at: NOW - daysAgo * DAY,
      created: false,
      from: { id: from, name: from },
      to: { id: to, name: to },
    });
    const events = [
      created("a"),
      created("b"),
      created("c"),
      move("a", 8, "todo", "doing"),
      move("b", 8, "todo", "doing"),
      move("c", 8, "todo", "doing"),
      move("c", 2, "doing", "done"),
    ];
    const insights = computeInsights({ columns, cards, events, now: NOW, flowDays: 30 });
    expect(insights.aging.map((a) => a.cardId)).toEqual(["a"]);
    expect(insights.totalCards).toBe(3);
    // The archived card that reached Done still counts as finished work.
    expect(insights.throughput.reduce((sum, w) => sum + w.count, 0)).toBe(1);
  });
});
