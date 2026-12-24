import path from "node:path";
import { expect, test } from "@playwright/test";
import { axeViolations, column, loginAs } from "./helpers";

// Jira import (docs/IMPORT_JIRA.md): upload, preview, confirm, open the board.
const FIXTURES = path.join(__dirname, "..", "src", "lib", "__tests__", "fixtures");

test("imports a Jira XML export into a new board after a preview", async ({ page }) => {
  await loginAs(page, "admin");
  await page.goto("/tasks/import");
  await expect(page.getByRole("heading", { name: "Import from Jira", level: 2 })).toBeVisible();

  await page.getByLabel("Jira file (.xml or .json)").setInputFiles(path.join(FIXTURES, "jira-export.xml"));
  await expect(page.getByRole("region", { name: "Import from Jira" }).getByLabel("Import into")).toHaveValue("");
  await page.getByRole("region", { name: "Import from Jira" }).getByRole("button", { name: "Preview" }).click();

  const preview = page.getByRole("region", { name: "New board: Kanbun Pilot" });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("3 cards, 3 new columns, 2 checklist items, 2 comments, 3 tags.");
  const columns = preview.getByRole("table", { name: "Columns" });
  await expect(columns.getByRole("rowheader")).toHaveText(["To Do", "In Progress", "Done"]);
  await expect(columns.getByRole("row", { name: /^Done/ })).toContainText("New column");
  await expect(preview).toContainText("No Kanbun user with the same email for:");
  await expect(preview).toContainText("Marta Nowak <marta@example.com>");
  expect(await axeViolations(page)).toEqual([]);

  await preview.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByText("Jira issues imported into Kanbun Pilot.")).toBeVisible();
  await page.getByRole("link", { name: "Open Kanbun Pilot" }).click();
  await page.waitForURL(/\/tasks\/[^/]+$/);

  await expect(column(page, "To Do").getByText("Write the docs")).toBeVisible();
  await expect(column(page, "In Progress").getByText("Design the landing page")).toBeVisible();
  await expect(column(page, "Done").getByText("Set up CI & deploys")).toBeVisible();
  // The subtask is a checklist item of its parent, not a card.
  await expect(page.getByText("Write the pipeline config")).toHaveCount(0);
});

test("rejects an XML file with a DOCTYPE", async ({ page }) => {
  await loginAs(page, "admin");
  await page.goto("/tasks/import");
  await page.getByLabel("Jira file (.xml or .json)").setInputFiles({
    name: "evil.xml",
    mimeType: "application/xml",
    buffer: Buffer.from('<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss><channel/></rss>'),
  });
  await page.getByRole("region", { name: "Import from Jira" }).getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("region", { name: "Import from Jira" }).getByRole("alert")).toContainText(
    "document type declaration (DOCTYPE)"
  );
});

test("puts sprint, epic and story points into the custom fields chosen in the preview", async ({ page }) => {
  await loginAs(page, "admin");
  await page.goto("/tasks/import");
  await page.getByLabel("Jira file (.xml or .json)").setInputFiles(path.join(FIXTURES, "jira-agile.json"));
  await page.getByRole("region", { name: "Import from Jira" }).getByRole("button", { name: "Preview" }).click();

  const preview = page.getByRole("region", { name: "New board: Web Shop" });
  const fields = preview.getByRole("table", { name: "Custom fields" });
  await expect(fields.getByRole("rowheader")).toHaveText([
    "Issue type",
    "Epic",
    "Sprint",
    "Story points",
    "Components",
    "Fix versions",
  ]);
  await expect(fields.getByLabel("Story points")).toHaveValue("new");
  await expect(fields.getByLabel("Story points").locator("option:checked")).toHaveText("New field “Story points” (Number)");
  await expect(fields.getByLabel("Components").locator("option:checked")).toHaveText("New field “Components” (Text)");
  await fields.getByLabel("Issue type").selectOption("skip");
  expect(await axeViolations(page)).toEqual([]);

  await preview.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByText("Jira issues imported into Web Shop.")).toBeVisible();
  await page.getByRole("link", { name: "Open Web Shop" }).click();
  await page.waitForURL(/\/tasks\/[^/]+$/);

  // Stories under the epic stay cards, next to the epic itself.
  await expect(column(page, "To Do").getByText("Card form")).toBeVisible();
  await expect(column(page, "In Progress").getByText("Checkout redesign")).toBeVisible();
  await column(page, "To Do").getByText("Card form").click();
  const panel = page.getByRole("dialog", { name: "Open card" });
  await expect(panel.getByLabel("Sprint", { exact: true }).locator("option:checked")).toHaveText("Sprint 2");
  await expect(panel.getByLabel("Story points", { exact: true })).toHaveValue("5");
  await expect(panel.getByLabel("Issue type", { exact: true })).toHaveCount(0);
});
