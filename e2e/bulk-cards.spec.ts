import { expect, test, type Page } from "@playwright/test";
import { axeViolations, card, column, loginAs, openDemoBoard, toast } from "./helpers";

// Several cards at once (docs/BULK_EDIT.md). Works on an empty copy of the
// demo board with its own cards, so other tests (which change the demo
// board) neither affect it nor see its cards.

async function copyDemoBoard(page: Page) {
  await openDemoBoard(page);
  await page.goto(`${page.url()}/settings`);
  const form = page.getByRole("form", { name: "Copy board" });
  const name = `Bulk ${Date.now()}`;
  await form.getByLabel("Name of the new board").fill(name);
  await form.getByLabel("Copy the cards too").uncheck();
  await form.getByRole("button", { name: "Copy board" }).click();
  await page.waitForURL((url) => /\/tasks\/[^/]+$/.test(url.pathname) && !url.pathname.endsWith("/settings"));
  await expect(page.getByRole("heading", { name })).toBeVisible();
  return page.url();
}

const stamp = Date.now();
const ONE = `Bulk one ${stamp}`;
const TWO = `Bulk two ${stamp}`;
const THREE = `Bulk three ${stamp}`;

test("select cards with the mouse, the keyboard and the column menu, then change them and undo", async ({ page }) => {
  await loginAs(page, "admin");
  const board = await copyDemoBoard(page);
  try {
    const backlog = column(page, "Backlog");
    await backlog.getByRole("button", { name: "Add card" }).click();
    await backlog.getByPlaceholder("Title").fill([ONE, TWO, THREE].join("\n"));
    await backlog.getByRole("button", { name: "Add", exact: true }).click();
    await expect(backlog.locator("[data-card-id]")).toHaveCount(3);
    await page.keyboard.press("Escape");
    const bar = page.getByRole("region", { name: "Selected cards" });

    // Ctrl or Cmd and a click selects; then a plain click does too.
    await card(page, "Backlog", ONE).getByRole("link").first().click({ modifiers: ["ControlOrMeta"] });
    await expect(bar).toContainText("1 card selected");
    await expect(page).toHaveURL(board);
    await card(page, "Backlog", TWO).getByRole("link").first().click();
    await expect(bar).toContainText("2 cards selected");
    await expect(card(page, "Backlog", ONE).getByRole("link").first()).toHaveAccessibleName(/^Selected, /);
    const violations = await axeViolations(page);
    expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);

    // Move both, then undo.
    await bar.getByRole("button", { name: "Move" }).click();
    await page.getByRole("menuitem", { name: "In progress" }).click();
    await expect(toast(page)).toContainText("2 cards changed");
    await expect(bar).toBeHidden();
    await expect(card(page, "In progress", ONE)).toHaveCount(1);
    await expect(card(page, "In progress", TWO)).toHaveCount(1);
    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(toast(page)).toContainText("Changes undone");
    await expect(card(page, "Backlog", ONE)).toHaveCount(1);
    await expect(card(page, "Backlog", TWO)).toHaveCount(1);

    // Keyboard: x on the focused card, Esc clears.
    await card(page, "Backlog", THREE).getByRole("link").first().focus();
    await page.keyboard.press("x");
    await expect(bar).toContainText("1 card selected");
    await page.keyboard.press("Escape");
    await expect(bar).toBeHidden();

    // The column menu selects all its cards; set the priority of all three.
    await backlog.getByRole("button", { name: "Actions for column Backlog" }).click();
    await page.getByRole("menuitem", { name: "Select all cards" }).click();
    await expect(bar).toContainText("3 cards selected");
    await bar.getByRole("button", { name: "Priority" }).click();
    await page.getByRole("menuitem", { name: "Critical" }).click();
    await expect(toast(page)).toContainText("3 cards changed");
    await card(page, "Backlog", THREE).getByRole("link").first().click();
    await expect(page.getByRole("dialog", { name: "Open card" }).getByText("Critical").first()).toBeVisible();
    await page.goto(board);

    // The card menu selects too; archive two, then undo.
    const three = card(page, "Backlog", THREE);
    await three.hover();
    await three.getByRole("button", { name: `Actions for ${THREE}` }).click();
    await page.getByRole("menuitem", { name: "Select", exact: true }).click();
    await card(page, "Backlog", ONE).getByRole("link").first().click({ modifiers: ["ControlOrMeta"] });
    await bar.getByRole("button", { name: "Archive" }).click();
    await expect(toast(page)).toContainText("2 cards changed");
    await expect(backlog.locator("[data-card-id]")).toHaveCount(1);
    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(toast(page)).toContainText("Changes undone");
    await expect(backlog.locator("[data-card-id]")).toHaveCount(3);
  } finally {
    // Clean up: other tests count boards and search the demo cards.
    await page.goto(`${board}/settings`);
    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    await page.waitForURL(/\/tasks$/);
  }
});

test("select rows in the list view with checkboxes and Shift, then tag them and undo", async ({ page }) => {
  await loginAs(page, "admin");
  const board = await copyDemoBoard(page);
  try {
    const backlog = column(page, "Backlog");
    const titles = [`List one ${stamp}`, `List two ${stamp}`, `List three ${stamp}`];
    await backlog.getByRole("button", { name: "Add card" }).click();
    await backlog.getByPlaceholder("Title").fill(titles.join("\n"));
    await backlog.getByRole("button", { name: "Add", exact: true }).click();
    await expect(backlog.locator("[data-card-id]")).toHaveCount(3);
    await page.keyboard.press("Escape");

    await page.goto(`${board}?view=list`);
    const list = page.getByRole("region", { name: "Cards on this board" });
    const bar = page.getByRole("region", { name: "Selected cards" });
    const row = (title: string) => list.getByRole("row").filter({ hasText: title });

    // A checkbox, then Shift and another one: the range between them.
    await list.getByRole("checkbox", { name: `Select ${titles[0]}` }).click();
    await expect(bar).toContainText("1 card selected");
    await list.getByRole("checkbox", { name: `Select ${titles[2]}` }).click({ modifiers: ["Shift"] });
    await expect(bar).toContainText("3 cards selected");
    await expect(list.getByRole("checkbox", { name: `Select ${titles[1]}` })).toBeChecked();
    await expect(list.getByRole("checkbox", { name: "Select all cards in the list" })).toBeChecked();
    const violations = await axeViolations(page);
    expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);

    // Tag all three, then undo.
    await bar.getByRole("button", { name: "Tags" }).click();
    await page.getByRole("menuitem", { name: "Add tag" }).click();
    await page.getByRole("menuitem", { name: "Design" }).click();
    await expect(toast(page)).toContainText("3 cards changed");
    for (const title of titles) await expect(row(title)).toContainText("Design");
    await toast(page).getByRole("button", { name: "Undo" }).click();
    await expect(toast(page)).toContainText("Changes undone");
    for (const title of titles) await expect(row(title)).not.toContainText("Design");

    // The header checkbox, a click on a title while selecting, and Esc.
    await list.getByRole("checkbox", { name: "Select all cards in the list" }).click();
    await expect(bar).toContainText("3 cards selected");
    await row(titles[1]).getByRole("link").click();
    await expect(bar).toContainText("2 cards selected");
    await expect(page).toHaveURL(/view=list/);
    await page.keyboard.press("Escape");
    await expect(bar).toBeHidden();
  } finally {
    await page.goto(`${board}/settings`);
    await page.getByRole("button", { name: "Delete", exact: true }).first().click();
    await page.waitForURL(/\/tasks$/);
  }
});
