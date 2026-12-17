import { expect, test } from "@playwright/test";
import { axeViolations, card, column, loginAs, openDemoBoard, toast } from "./helpers";

// Duplicating a card and copying a board. Everything happens on a copy of the
// demo board, so other tests keep the cards they expect.

test("copy a board with its cards, duplicate a card there, then copy only the setup", async ({ page }) => {
  await loginAs(page, "admin");
  await openDemoBoard(page);
  const source = page.url();
  const cards = await column(page, "To do").locator("[data-card-id]").count();
  expect(cards).toBeGreaterThan(0);

  await page.goto(`${source}/settings`);
  const form = page.getByRole("form", { name: "Copy board" });
  await expect(form.getByLabel("Name of the new board")).toHaveValue(/ \(copy\)$/);
  const name = `Copied ${Date.now()}`;
  await form.getByLabel("Name of the new board").fill(name);
  await form.getByLabel("Copy the cards too").check();
  const violations = await axeViolations(page);
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
  await form.getByRole("button", { name: "Copy board" }).click();
  await page.waitForURL((url) => /\/tasks\/[^/]+$/.test(url.pathname));
  const copied = page.url();
  expect(copied).not.toBe(source);
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(column(page, "To do").locator("[data-card-id]")).toHaveCount(cards);

  // Duplicate from the card menu.
  const title = "Hero section illustrations";
  const first = card(page, "To do", title);
  await first.hover();
  await first.getByRole("button", { name: `Actions for ${title}` }).click();
  await page.getByRole("menuitem", { name: "Duplicate card" }).click();
  await expect(toast(page)).toContainText(`Duplicated "${title}"`);
  await expect(card(page, "To do", title)).toHaveCount(2);

  // And from the open card; the history names the original.
  await card(page, "To do", title).nth(1).getByRole("link").first().click();
  const panel = page.getByRole("dialog", { name: "Open card" });
  await expect(panel.getByText(`as a copy of ${title}`)).toBeVisible();
  await panel.getByRole("button", { name: "Duplicate card" }).click();
  await expect(card(page, "To do", title)).toHaveCount(3);

  // Without the cards: the same columns, empty.
  await page.goto(`${copied}/settings`);
  await form.getByLabel("Name of the new board").fill(`${name} empty`);
  await form.getByRole("button", { name: "Copy board" }).click();
  await page.waitForURL((url) => /\/tasks\/[^/]+$/.test(url.pathname) && url.href !== copied);
  await expect(page.getByRole("heading", { name: `${name} empty` })).toBeVisible();
  await expect(column(page, "To do")).toBeVisible();
  await expect(page.locator("[data-card-id]")).toHaveCount(0);

  // Clean up: other tests count boards.
  for (const url of [page.url(), copied]) {
    await page.goto(`${url}/settings`);
    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    await page.waitForURL(/\/tasks$/);
  }
});
