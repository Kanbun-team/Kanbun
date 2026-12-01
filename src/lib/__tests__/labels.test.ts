import { describe, expect, it } from "vitest";
import { PRIORITIES, priorityBadgeClass } from "@/lib/labels";

describe("priorityBadgeClass", () => {
  it("shows a pill only for High and Critical", () => {
    expect(PRIORITIES.filter((p) => priorityBadgeClass(p) !== null)).toEqual(["high", "critical"]);
  });

  it("uses amber for High and vermilion for Critical", () => {
    expect(priorityBadgeClass("high")).toContain("text-warning");
    expect(priorityBadgeClass("critical")).toContain("text-danger");
  });

  it("shows nothing for unknown values", () => {
    expect(priorityBadgeClass("")).toBeNull();
    expect(priorityBadgeClass("urgent")).toBeNull();
  });
});
