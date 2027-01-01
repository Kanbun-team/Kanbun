import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { makeZip } from "../src/server/__tests__/zip-fixture";
import { axeViolations, column, loginAs } from "./helpers";

// Focalboard import (docs/IMPORT_FOCALBOARD.md): upload an archive with two
// boards, pick one in the preview, confirm, open the board with its files.
const FIXTURES = path.join(__dirname, "..", "src", "lib", "__tests__", "fixtures");
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name), "utf8");
// A 1x1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);
const ARCHIVE = makeZip([
  { name: "version.json", data: '{"version":2,"date":1767225600000}' },
  { name: "bfb3/board.jsonl", data: fixture("focalboard-other.jsonl") },
  { name: "bfb1/board.jsonl", data: fixture("focalboard-board.jsonl") },
  { name: "bfb1/7img.png", data: PNG, method: 0 },
  { name: "bfb1/7att.pdf", data: "%PDF-1.4\n% small\n" },
]);

test("imports a board from a Focalboard archive after a preview", async ({ page }) => {
  await loginAs(page, "admin");
  await page.goto("/tasks/import");
  const section = page.getByRole("region", { name: "Import from Focalboard" });
  await expect(section.getByRole("heading", { name: "Import from Focalboard", level: 2 })).toBeVisible();

  await section.getByLabel("Focalboard archive (.boardarchive)").setInputFiles({
    name: "boards.boardarchive",
    mimeType: "application/zip",
    buffer: ARCHIVE,
  });
  await section.getByRole("button", { name: "Preview" }).click();

  // The first board of the archive, with a choice of the others.
  await expect(section.getByRole("region", { name: "New board: Other board" })).toBeVisible();
  await section.getByLabel("Board in the archive").selectOption({ label: "Launch plan (4 cards)" });
  const preview = section.getByRole("region", { name: "New board: Launch plan" });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("4 cards, 4 new columns, 2 checklist items, 1 comments, 2 tags.");
  await expect(preview.getByRole("table", { name: "Columns" }).getByRole("rowheader")).toHaveText(["No Status", "To do", "Doing", "Done"]);
  await expect(preview).toContainText("Custom fields: Priority (Dropdown), Estimate (Number), Due (Date), Approved (Checkbox), Spec (Link), Contact (Text).");
  await expect(preview).toContainText("Properties with no matching field type are left out: Owner, Updated by.");
  await expect(preview).toContainText("Card templates: 1.");
  await expect(preview).toContainText("Images and files to attach: 2.");
  await expect(preview).toContainText("Files missing from the archive are left out (1).");
  expect(await axeViolations(page)).toEqual([]);

  await preview.getByRole("button", { name: "Import", exact: true }).click();
  await expect(section.getByText("Focalboard board imported into Launch plan.")).toBeVisible();
  await expect(section.getByText("Files attached: 2. Left out: 1.")).toBeVisible();
  await section.getByRole("link", { name: "Open Launch plan" }).click();
  await page.waitForURL(/\/tasks\/[^/]+$/);

  await expect(column(page, "No Status").getByText("Ship")).toBeVisible();
  await expect(column(page, "To do").getByText("Write copy")).toBeVisible();
  await column(page, "To do").getByText("Write copy").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("spec.pdf")).toBeVisible();
  await expect(dialog.getByText("Looks good")).toBeVisible();
  await page.keyboard.press("Escape");

  // Clean up: other tests count boards.
  await page.goto(`${page.url().replace(/\?.*$/, "")}/settings`);
  await page.getByRole("button", { name: "Delete", exact: true }).first().click();
  await page.waitForURL(/\/tasks$/);
});

test("refuses a file that is not a Focalboard archive", async ({ page }) => {
  await loginAs(page, "admin");
  await page.goto("/tasks/import");
  const section = page.getByRole("region", { name: "Import from Focalboard" });
  await section.getByLabel("Focalboard archive (.boardarchive)").setInputFiles({
    name: "notes.zip",
    mimeType: "application/zip",
    buffer: makeZip([{ name: "notes.txt", data: "hello" }]),
  });
  await section.getByRole("button", { name: "Preview" }).click();
  await expect(section.getByRole("alert")).toContainText("This does not look like a Focalboard archive.");
});
