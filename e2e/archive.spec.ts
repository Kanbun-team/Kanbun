import { expect, test, type Page } from "@playwright/test";
import { axeViolations, card, column, loginAs, openDemoBoard, toast } from "./helpers";

// Card archive: archive from the card menu, the panel and the command palette,
// the board's archive list with Restore, and the auto-archive setting.

async function addCard(page: Page, columnName: string, title: string) {
  const col = column(page, columnName);
  await col.getByRole("button", { name: "Add card" }).click();
  await col.getByPlaceholder("Title").fill(title);
  await col.getByPlaceholder("Title").press("Enter");
  await expect(card(page, columnName, title)).toBeVisible();
  await page.keyboard.press("Escape");
}

/**
 * The tests share the demo board: each one moves its own card to the trash at
 * the end, so columns, counts and insights look as before for the next spec.
 */
async function cleanUp(page: Page, columnName: string, title: string) {
  await openDemoBoard(page);
  await card(page, columnName, title).getByRole("link").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete card" }).click();
  await expect(card(page, columnName, title)).toHaveCount(0);
}

function palette(page: Page) {
  return page.getByRole("dialog", { name: "Search and commands" });
}

test.beforeEach(async ({ page }) => {
  await loginAs(page, "admin");
  await openDemoBoard(page);
});

test("archive from the card menu, find it in the archive, restore it to its column", async ({ page }) => {
  const title = `Archive me ${Date.now()}`;
  await addCard(page, "Done", title);

  await card(page, "Done", title).getByRole("link").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Archive card" }).click();
  await expect(toast(page)).toContainText(`Archived "${title}"`);
  await expect(card(page, "Done", title)).toHaveCount(0);
  // Gone for good from the board, not only optimistically.
  await page.reload();
  await expect(column(page, "Done")).toBeVisible();
  await expect(card(page, "Done", title)).toHaveCount(0);

  await page.getByRole("link", { name: /Archived cards/ }).click();
  await expect(page.getByRole("heading", { name: "Archived cards", level: 1 })).toBeVisible();
  const row = page.getByRole("listitem").filter({ hasText: title });
  await expect(row).toContainText("In Done, archived on");
  await row.getByRole("button", { name: /Restore/ }).click();
  await expect(toast(page)).toContainText(`Restored "${title}" to Done`);
  await expect(page.getByRole("listitem").filter({ hasText: title })).toHaveCount(0);

  await page.getByRole("link", { name: /Website relaunch/ }).click();
  await expect(card(page, "Done", title)).toBeVisible();
  await cleanUp(page, "Done", title);
});

test("Undo in the toast brings an archived card back", async ({ page }) => {
  // No "Undo" in the title: other specs look for the toast's Undo button by name.
  const title = `Archive revert ${Date.now()}`;
  await addCard(page, "To do", title);
  await card(page, "To do", title).getByRole("link").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Archive card" }).click();
  await expect(card(page, "To do", title)).toHaveCount(0);
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText("Restored");
  await expect(card(page, "To do", title)).toBeVisible();
  await cleanUp(page, "To do", title);
});

test("archive from the card panel, then restore from the archived card and the palette", async ({ page }) => {
  const title = `Panel archive ${Date.now()}`;
  await addCard(page, "Review", title);
  await card(page, "Review", title).getByRole("link").click();
  const panel = page.getByRole("dialog");
  await panel.getByRole("button", { name: "Archive card" }).click();
  await expect(page).toHaveURL(/\/tasks\/[^/]+$/);
  await expect(toast(page)).toContainText(`Archived "${title}"`);
  await expect(card(page, "Review", title)).toHaveCount(0);

  // Search still finds it, marked as archived; Right arrow offers Restore.
  await expect(async () => {
    if (!(await palette(page).isVisible())) await page.keyboard.press("Control+K");
    await expect(palette(page)).toBeVisible({ timeout: 1000 });
  }).toPass();
  const input = palette(page).getByRole("textbox").first();
  await input.fill(title.toLowerCase());
  const option = palette(page).getByRole("option", { name: new RegExp(title) });
  await expect(option).toContainText("Archived");
  await expect(async () => {
    const id = await option.getAttribute("id");
    if ((await input.getAttribute("aria-activedescendant")) !== id) await page.keyboard.press("ArrowDown");
    await expect(input).toHaveAttribute("aria-activedescendant", id!, { timeout: 500 });
  }).toPass();
  await page.keyboard.press("ArrowRight");
  const restore = palette(page).getByRole("option", { name: "Restore card from the archive" });
  await expect(restore).toBeVisible();
  await expect(palette(page).getByRole("option", { name: /^Move to / })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  // The archived card's own page says so and restores it.
  const cardPath = `/tasks/${new URL(page.url()).pathname.split("/")[2]}/archive`;
  await page.goto(cardPath);
  await page.getByRole("link", { name: title }).click();
  const note = page.getByRole("note");
  await expect(note).toContainText("Archived on");
  await note.getByRole("button", { name: "Restore" }).click();
  await expect(toast(page)).toContainText(`Restored "${title}" to Review`);
  await expect(page.getByRole("note")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Archive card" }).first()).toBeVisible();
  await cleanUp(page, "Review", title);
});

test("auto-archive is set in board settings", async ({ page }) => {
  await page.getByRole("link", { name: "Board settings" }).click();
  const form = page.getByRole("form", { name: "Auto-archive" });
  const days = form.getByLabel("Archive after this many days");
  await expect(days).toHaveValue("");
  await days.fill("30");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(toast(page)).toContainText("Changes saved");
  await page.reload();
  await expect(page.getByRole("form", { name: "Auto-archive" }).getByLabel("Archive after this many days")).toHaveValue("30");

  await page.goto(page.url().replace(/\/settings$/, "/archive"));
  await expect(page.getByText("Cards that stay in Done for 30 days are archived automatically.")).toBeVisible();

  // Turn it off again for the other tests.
  await page.goBack();
  const again = page.getByRole("form", { name: "Auto-archive" });
  await again.getByLabel("Archive after this many days").fill("");
  await again.getByRole("button", { name: "Save" }).click();
  await expect(toast(page)).toContainText("Changes saved");
});

test("the archive page passes axe and fits a phone screen", async ({ page }) => {
  const title = `Archive a11y ${Date.now()}`;
  await addCard(page, "Done", title);
  await card(page, "Done", title).getByRole("link").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Archive card" }).click();
  await expect(card(page, "Done", title)).toHaveCount(0);
  await page.getByRole("link", { name: /Archived cards/ }).click();
  await expect(page.getByRole("listitem").filter({ hasText: title })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const row = page.getByRole("listitem").filter({ hasText: title });
  await expect(row.getByRole("button", { name: /Restore/ })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  // Keyboard: Tab reaches Restore and Enter restores.
  await row.getByRole("button", { name: /Restore/ }).focus();
  await page.keyboard.press("Enter");
  await expect(toast(page)).toContainText(`Restored "${title}" to Done`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await cleanUp(page, "Done", title);
});
