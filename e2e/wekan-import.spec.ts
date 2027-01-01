import path from "node:path";
import { expect, test } from "@playwright/test";
import { axeViolations, column, loginAs } from "./helpers";

// WeKan import (docs/IMPORT_WEKAN.md): upload, preview, confirm, open the board.
const FIXTURES = path.join(__dirname, "..", "src", "lib", "__tests__", "fixtures");

test("imports a WeKan board export into a new board after a preview", async ({ page }) => {
  await loginAs(page, "admin");
  await page.goto("/tasks/import");
  const section = page.getByRole("region", { name: "Import from WeKan" });
  await expect(section.getByRole("heading", { name: "Import from WeKan", level: 2 })).toBeVisible();

  await section.getByLabel("WeKan board export (.json)").setInputFiles(path.join(FIXTURES, "wekan-board.json"));
  await expect(section.getByLabel("Import into")).toHaveValue("");
  await section.getByRole("button", { name: "Preview" }).click();

  const preview = section.getByRole("region", { name: "New board: Office move" });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("3 cards, 2 new columns, 3 checklist items, 2 comments, 5 tags.");
  const columns = preview.getByRole("table", { name: "Columns" });
  await expect(columns.getByRole("rowheader")).toHaveText(["To do", "Doing"]);
  await expect(preview).toContainText("Custom fields: Budget (Number), Room (Dropdown)");
  await expect(preview).toContainText("Archived lists, swimlanes and cards are left out (5).");
  await expect(preview).toContainText("Files to attach: 2.");
  await expect(preview).toContainText("Attachments not in the export are left out (1).");
  await expect(preview).toContainText("Zed Unknown (@zed)");
  expect(await axeViolations(page)).toEqual([]);

  await preview.getByRole("button", { name: "Import", exact: true }).click();
  await expect(section.getByText("WeKan board imported into Office move.")).toBeVisible();
  await expect(section.getByText("Files attached: 2. Left out: 1.")).toBeVisible();
  await section.getByRole("link", { name: "Open Office move" }).click();
  await page.waitForURL(/\/tasks\/[^/]+$/);

  await expect(column(page, "To do").getByText("Order desks")).toBeVisible();
  await expect(column(page, "To do").getByText("Swimlane: Furniture")).toBeVisible();
  await expect(column(page, "Doing").getByText("Book movers")).toBeVisible();
  await expect(page.getByText("Archived card", { exact: true })).toHaveCount(0);

  // Clean up: other tests count boards.
  await page.goto(`${page.url()}/settings`);
  await page.getByRole("button", { name: "Delete", exact: true }).first().click();
  await page.waitForURL(/\/tasks$/);
});

test("refuses a file that is not a WeKan export", async ({ page }) => {
  await loginAs(page, "admin");
  await page.goto("/tasks/import");
  const section = page.getByRole("region", { name: "Import from WeKan" });
  await section.getByLabel("WeKan board export (.json)").setInputFiles({
    name: "trello.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ name: "Trello board", lists: [], cards: [] })),
  });
  await section.getByRole("button", { name: "Preview" }).click();
  await expect(section.getByRole("alert")).toContainText("This does not look like a WeKan board export.");
});
