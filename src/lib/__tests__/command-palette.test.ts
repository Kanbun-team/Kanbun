import { describe, expect, it } from "vitest";
import { cardUrl, deadlineField, deadlineLabel, matchesOption, onFirst, personName } from "@/lib/command-palette";
import { searchTerms } from "@/lib/search-query";

describe("command palette card actions", () => {
  it("builds the card link the address bar shows", () => {
    expect(cardUrl("https://kanbun.example", "b1", "c1")).toBe("https://kanbun.example/tasks/b1/cards/c1");
    expect(cardUrl("http://localhost:3000/", "b 1", "c/1")).toBe("http://localhost:3000/tasks/b%201/cards/c%2F1");
  });

  it("stores picked dates at UTC midnight and clears with an empty field", () => {
    expect(deadlineField("2026-12-24")).toBe("2026-12-24T00:00:00.000Z");
    expect(deadlineField(null)).toBe("");
    expect(new Date(deadlineField("2026-02-28")).toISOString().slice(0, 10)).toBe("2026-02-28");
  });

  it("formats a deadline as the calendar date, whatever the time zone", () => {
    expect(deadlineLabel("2026-12-24", "en-US")).toBe("Dec 24, 2026");
    expect(deadlineLabel("2026-01-01", "de-DE")).toBe("1. Jan. 2026");
  });

  it("filters options by label or keywords, accent-insensitive", () => {
    expect(matchesOption("Assign Łukasz Wiśniewski", "lukasz", searchTerms("lukasz"))).toBe(true);
    expect(matchesOption("Assign Marta Nowak", "marta", searchTerms("mnowak"))).toBe(false);
    expect(matchesOption("Assign Marta Nowak", "mnowak", searchTerms("mnowak"))).toBe(true);
    expect(matchesOption("Add tag Bug", undefined, searchTerms("bug"))).toBe(true);
    expect(matchesOption("Add tag Bug", undefined, searchTerms("remove"))).toBe(false);
    expect(matchesOption("Anything", undefined, [])).toBe(true);
  });

  it("lists what is on the card first, keeping the board order", () => {
    const tags = [
      { id: "a", on: false },
      { id: "b", on: true },
      { id: "c", on: false },
      { id: "d", on: true },
    ];
    expect(onFirst(tags).map((t) => t.id)).toEqual(["b", "d", "a", "c"]);
    expect(onFirst([])).toEqual([]);
  });

  it("names people by display name, falling back to the username", () => {
    expect(personName({ displayName: "Ada Admin", username: "admin" })).toBe("Ada Admin");
    expect(personName({ displayName: null, username: "julia" })).toBe("julia");
    expect(personName({ displayName: "  ", username: "piotr" })).toBe("piotr");
  });
});
