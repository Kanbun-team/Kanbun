import { describe, expect, it } from "vitest";
import {
  CARD_FACE_MAX_PILLS,
  CARD_FACE_VALUE_MAX,
  cardFaceFields,
  cardFacePills,
  clipText,
  formatFieldValue,
  toFieldDef,
  toFieldDefs,
  type FieldDef,
} from "@/lib/custom-fields";
import { LOCALES, tn } from "@/lib/i18n";
import { exportBoardSchema } from "@/lib/transfer/format";

// Custom fields on the card face (docs/CUSTOM_FIELDS.md, "On the card face"):
// which fields show, how their values are formatted and clipped, and the cap
// with a "+N" pill.

const client: FieldDef = { id: "f1", name: "Client", type: "text", options: [], showOnCard: true };
const estimate: FieldDef = { id: "f2", name: "Estimate", type: "number", options: [], showOnCard: true };
const goLive: FieldDef = { id: "f3", name: "Go-live", type: "date", options: [], showOnCard: true };
const size: FieldDef = {
  id: "f4",
  name: "Size",
  type: "dropdown",
  options: [
    { id: "s", name: "Small" },
    { id: "l", name: "Large" },
  ],
  showOnCard: true,
};
const secret: FieldDef = { id: "f5", name: "Budget", type: "number", options: [] };

describe("showOnCard on field definitions", () => {
  it("is read from the stored row and left out when off", () => {
    const row = { id: "f1", name: "Client", type: "text", options: "[]" };
    expect(toFieldDef({ ...row, showOnCard: true })).toEqual({ id: "f1", name: "Client", type: "text", options: [], showOnCard: true });
    expect(toFieldDef({ ...row, showOnCard: false })).toEqual({ id: "f1", name: "Client", type: "text", options: [] });
    expect(toFieldDef(row)).not.toHaveProperty("showOnCard");
  });

  it("keeps only the fields marked to show, in board order", () => {
    expect(cardFaceFields([secret, size, client, { ...goLive, showOnCard: false }]).map((f) => f.id)).toEqual(["f4", "f1"]);
    expect(cardFaceFields(toFieldDefs([{ id: "x", name: "X", type: "text", options: "[]" }]))).toEqual([]);
  });

  it("is optional in the export format", () => {
    const base = { name: "B", columns: [] };
    const parsed = exportBoardSchema.parse({ ...base, fields: [{ name: "Size", type: "text", showOnCard: true }, { name: "Old", type: "text" }] });
    expect(parsed.fields.map((f) => f.showOnCard)).toEqual([true, undefined]);
  });
});

describe("cardFacePills", () => {
  const all = [client, estimate, goLive, size, secret];

  it("never shows a field that is not marked to show", () => {
    const { shown, hidden } = cardFacePills(all, { f5: "1000000" }, "en");
    expect(shown).toEqual([]);
    expect(hidden).toEqual([]);
    const pills = cardFacePills(all, { f1: "ACME", f5: "1000000" }, "en");
    expect([...pills.shown, ...pills.hidden].map((p) => p.fieldId)).toEqual(["f1"]);
  });

  it("leaves out empty values and options that were removed", () => {
    expect(cardFacePills(all, undefined, "en").shown).toEqual([]);
    expect(cardFacePills(all, {}, "en").shown).toEqual([]);
    expect(cardFacePills(all, { f1: "", f4: "gone" }, "en").shown).toEqual([]);
  });

  it("formats values like the card panel", () => {
    const { shown } = cardFacePills(all, { f1: "ACME", f2: "1234.5", f3: "2026-12-31", f4: "l" }, "en", 10);
    expect(shown.map((p) => [p.name, p.text])).toEqual([
      ["Client", "ACME"],
      ["Estimate", formatFieldValue(estimate, "1234.5", "en")],
      ["Go-live", formatFieldValue(goLive, "2026-12-31", "en")],
      ["Size", "Large"],
    ]);
    expect(shown[1].text).toBe("1,234.5");
    expect(shown[2].text).toBe("31 Dec 2026");
    const de = cardFacePills(all, { f2: "1234.5", f3: "2026-12-31" }, "de").shown;
    expect(de.map((p) => p.text)).toEqual(["1.234,5", formatFieldValue(goLive, "2026-12-31", "de")]);
  });

  it("formats number and date values in every locale", () => {
    for (const locale of LOCALES) {
      const { shown } = cardFacePills(all, { f2: "7.5", f3: "2026-03-01" }, locale);
      expect(shown).toHaveLength(2);
      expect(shown[0].text).toMatch(/7[.,٫]5/);
      expect(shown[1].text).toMatch(/2026/);
      expect(shown[1].text).not.toBe("2026-03-01");
    }
  });

  it("shows at most three and collapses the rest into +N", () => {
    expect(CARD_FACE_MAX_PILLS).toBe(3);
    const values = { f1: "ACME", f2: "8", f3: "2026-12-31", f4: "s" };
    const { shown, hidden } = cardFacePills(all, values, "en");
    expect(shown.map((p) => p.fieldId)).toEqual(["f1", "f2", "f3"]);
    expect(hidden.map((p) => p.fieldId)).toEqual(["f4"]);
    const three = cardFacePills(all, { f1: "ACME", f2: "8", f4: "s" }, "en");
    expect(three.shown).toHaveLength(3);
    expect(three.hidden).toEqual([]);
    expect(cardFacePills(all, values, "en", 0).hidden).toHaveLength(4);
  });

  it("clips long text and keeps the whole value for the tooltip", () => {
    const long = "A very long client name that goes on and on";
    const [pill] = cardFacePills(all, { f1: long }, "en").shown;
    expect(pill.full).toBe(long);
    expect(Array.from(pill.text).length).toBeLessThanOrEqual(CARD_FACE_VALUE_MAX);
    expect(pill.text.endsWith("…")).toBe(true);
    expect(long.startsWith(pill.text.slice(0, -1))).toBe(true);
  });
});

describe("clipText", () => {
  it("leaves short text alone and never splits an emoji", () => {
    expect(clipText("ACME", 24)).toBe("ACME");
    expect(clipText("x".repeat(24), 24)).toBe("x".repeat(24));
    expect(clipText("x".repeat(25), 24)).toBe("x".repeat(23) + "…");
    expect(clipText("🚀".repeat(10), 5)).toBe("🚀".repeat(4) + "…");
    expect(clipText("ab   cd", 5)).toBe("ab…");
  });
});

describe("the +N label", () => {
  it("exists in every locale", () => {
    for (const locale of LOCALES) {
      for (const n of [1, 2, 5, 17]) {
        const text = tn("cardMoreFieldsA11y", n, locale);
        expect(text).toContain(String(n));
        expect(text).not.toContain("cardMoreFieldsA11y");
      }
    }
  });
});
