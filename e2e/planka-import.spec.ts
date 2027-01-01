import { expect, test } from "@playwright/test";
import { axeViolations, column, loginAs } from "./helpers";
import { PLANKA_PASSWORD, startFakePlanka, type FakePlanka } from "../src/server/__tests__/fake-planka";

// PLANKA import (docs/IMPORT_PLANKA.md): sign in to a (fake) PLANKA, pick a
// board, preview, import, open the board. The e2e server runs with
// WEBHOOK_ALLOW_PRIVATE=1, so it may reach the fake on localhost.

let planka: FakePlanka;
test.beforeEach(async () => {
  planka = await startFakePlanka();
});
test.afterEach(async () => {
  await planka.close();
});

test("imports a PLANKA board into a new board after a preview", async ({ page }) => {
  await loginAs(page, "admin");
  await page.goto("/tasks/import");
  const section = page.getByRole("region", { name: "Import from PLANKA" });
  await expect(section).toBeVisible();

  await section.getByLabel("PLANKA address").fill(`${planka.url}/boards/1`);
  await section.getByLabel("Email or username", { exact: true }).fill("admin");
  await section.getByLabel("Password", { exact: true }).fill("wrong");
  await section.getByRole("button", { name: "Connect" }).click();
  await expect(section.getByRole("alert")).toContainText("PLANKA did not accept this email or username and password.");

  await section.getByLabel("Password", { exact: true }).fill(PLANKA_PASSWORD);
  await section.getByRole("button", { name: "Connect" }).click();
  await expect(section.getByText(/Connected to 127\.0\.0\.1:\d+ \(PLANKA 2\.3\.1\)\./)).toBeVisible();
  await expect(section.getByLabel("PLANKA board")).toHaveValue("1");
  expect(await axeViolations(page)).toEqual([]);

  await section.getByRole("button", { name: "Preview" }).click();
  const preview = section.getByRole("region", { name: "New board: Website relaunch" });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("3 cards, 3 new columns, 2 checklist items, 2 comments, 2 tags.");
  await expect(preview.getByRole("table", { name: "Columns" }).getByRole("rowheader")).toHaveText(["To do", "Doing", "Done"]);
  await expect(preview).toContainText("Custom fields, as text fields: Contact, Budget, Quarter.");
  await expect(preview).toContainText("Files to attach: 3.");
  await expect(preview).toContainText(/Files larger than \d+ MB are left out and named on their card \(1\)\./);
  await expect(preview).toContainText("Olek Planka (@olek_planka)");
  expect(await axeViolations(page)).toEqual([]);

  await preview.getByRole("button", { name: "Import", exact: true }).click();
  await expect(section.getByText("PLANKA board imported into Website relaunch.")).toBeVisible();
  // The file PLANKA lost counts as left out, next to the one over the limit.
  await expect(section.getByText("Files attached: 2. Left out: 2.")).toBeVisible();
  expect(planka.signedOut).toHaveLength(1);
  await section.getByRole("link", { name: "Open Website relaunch" }).click();
  await page.waitForURL(/\/tasks\/[^/]+$/);
  await expect(column(page, "To do").getByText("Hero illustrations")).toBeVisible();
  await expect(column(page, "Doing").getByText("Write the copy")).toBeVisible();
  await expect(column(page, "Done").getByText("Pick a font")).toBeVisible();
});
