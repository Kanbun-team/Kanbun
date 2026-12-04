import { expect, test, type Page } from "@playwright/test";
import { axeViolations, card, loginAs, openDemoBoard, toast } from "./helpers";

// Custom fields (docs/CUSTOM_FIELDS.md): a board owner adds a dropdown and a
// number field in board settings, sets them on a card, sees them as list view
// columns, filters by one, and deletes the fields again. A member who is not
// an owner has no settings, and the values stay readable for everyone.

const listRows = (page: Page) => page.getByRole("region", { name: "Cards on this board" }).locator("tbody tr");

test("a board owner adds fields, sets them on a card, lists and filters by them", async ({ page }) => {
  const suffix = String(Date.now() % 100000);
  const size = `Size ${suffix}`;
  const estimate = `Estimate ${suffix}`;

  await loginAs(page, "marta");
  await openDemoBoard(page);
  const boardUrl = page.url();

  // Board settings: add a dropdown and a number field.
  await page.goto(`${boardUrl}/settings`);
  const section = page.getByRole("region", { name: "Custom fields" });
  const addForm = section.locator("form", { has: page.getByRole("button", { name: "Add field" }) });
  await addForm.getByLabel("Field name").fill(size);
  await addForm.getByLabel("Type").selectOption({ label: "Dropdown" });
  await addForm.getByLabel("Options").fill("Small\nMedium\nLarge");
  await addForm.getByRole("button", { name: "Add field" }).click();
  await expect(toast(page)).toContainText("Field added");
  await expect(section.getByRole("listitem").filter({ hasText: size })).toContainText("Small, Medium, Large");

  await addForm.getByLabel("Field name").fill(estimate);
  await addForm.getByLabel("Type").selectOption({ label: "Number" });
  await addForm.getByRole("button", { name: "Add field" }).click();
  await expect(section.getByRole("listitem").filter({ hasText: estimate })).toBeVisible();

  // Move the number field above the dropdown.
  await section.getByRole("button", { name: `Move ${estimate} up` }).click();
  await expect(section.getByRole("listitem").first()).toContainText(estimate);
  expect(await axeViolations(page)).toEqual([]);

  // The card panel: set both values.
  await page.goto(boardUrl);
  await card(page, "In progress", "Migrate blog to MDX").getByRole("link").click();
  await page.waitForURL(/\/cards\//);
  const panel = page.getByRole("dialog", { name: "Open card" });
  await panel.getByLabel(size, { exact: true }).selectOption({ label: "Large" });
  await expect(panel.getByRole("listitem").filter({ hasText: `set ${size} to Large` })).toBeVisible();
  const number = panel.getByLabel(estimate, { exact: true });
  await number.fill("5.50");
  await number.press("Enter");
  await expect(panel.getByRole("listitem").filter({ hasText: `set ${estimate} to 5.5` })).toBeVisible();
  await expect(number).toHaveValue("5.5");
  // A value that is not a number is refused and the old one stays.
  await number.fill("lots");
  await number.press("Enter");
  await expect(toast(page)).toContainText("isn't valid");
  await expect(number).toHaveValue("5.5");
  expect(await axeViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");

  // List view: a sortable column per field.
  await page.goto(`${boardUrl}?view=list`);
  const sizeHeader = page.getByRole("columnheader", { name: size });
  await expect(sizeHeader).toBeVisible();
  await expect(page.getByRole("columnheader", { name: estimate })).toBeVisible();
  await expect(listRows(page).filter({ hasText: "Migrate blog to MDX" })).toContainText("Large");
  await sizeHeader.getByRole("button").click();
  await expect(sizeHeader).toHaveAttribute("aria-sort", "ascending");
  // The only card with a value comes first; cards without one go last.
  await expect(listRows(page).first()).toContainText("Migrate blog to MDX");

  // Filter by the dropdown.
  await page.getByRole("button", { name: "Filter" }).click();
  await page.getByLabel("Custom field", { exact: true }).selectOption({ label: size });
  await page.getByLabel(`Value of ${size}`).selectOption({ label: "Large" });
  await expect(listRows(page)).toHaveCount(1);
  await page.getByLabel(`Value of ${size}`).selectOption({ label: "No value" });
  await expect(listRows(page).filter({ hasText: "Migrate blog to MDX" })).toHaveCount(0);
  await page.getByRole("button", { name: "Clear", exact: true }).click();

  // Deleting the fields removes them (and their values) everywhere.
  await page.goto(`${boardUrl}/settings`);
  for (const name of [size, estimate]) {
    await section.getByRole("button", { name: `Delete field ${name}` }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText(`Delete the field ${name}?`);
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(section.getByRole("listitem").filter({ hasText: name })).toHaveCount(0);
  }
  await page.goto(`${boardUrl}?view=list`);
  await expect(page.getByRole("columnheader", { name: size })).toHaveCount(0);
});
