import { expect, test, type Page } from "@playwright/test";
import { axeViolations, card, column, login, loginAs, openDemoBoard, PASSWORD } from "./helpers";

// Time tracking (docs/TIME_TRACKING.md): a board owner sets an estimate,
// logs time, runs the timer (one per person: starting it on a second card
// stops the first), sees the pill on the card face and deletes an entry. An
// observer guest sees the time read only.

async function addCard(page: Page, title: string) {
  const backlog = column(page, "Backlog");
  await backlog.getByRole("button", { name: "Add card" }).click();
  await backlog.getByPlaceholder("Title").fill(title);
  await backlog.getByPlaceholder("Title").press("Enter");
  await expect(card(page, "Backlog", title)).toBeVisible();
  await page.keyboard.press("Escape");
}

async function openCard(page: Page, title: string) {
  await card(page, "Backlog", title).getByRole("link").click();
  await page.waitForURL(/\/cards\//);
  const panel = page.getByRole("dialog", { name: "Open card" });
  await expect(panel.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  return panel;
}

test("a board owner estimates, logs time and runs the timer", async ({ page }) => {
  const stamp = String(Date.now() % 100000);
  const first = `Time tracked ${stamp}`;
  const second = `Timer target ${stamp}`;

  await loginAs(page, "marta");
  await openDemoBoard(page);
  const boardUrl = page.url();
  await addCard(page, first);
  await addCard(page, second);
  // No time and no estimate: no pill.
  await expect(card(page, "Backlog", first).locator("[data-time-pill]")).toHaveCount(0);

  let panel = await openCard(page, first);
  const time = panel.getByRole("region", { name: "Time", exact: true });
  await expect(time.locator("[data-time-summary]")).toHaveText("No time logged yet");

  // Estimate.
  const estimate = time.getByLabel("Estimate", { exact: true });
  await estimate.fill("2h");
  await estimate.press("Enter");
  await expect(panel.getByRole("listitem").filter({ hasText: "set the estimate to 2h" })).toBeVisible();
  await expect(time.locator("[data-time-summary]")).toHaveText("0m spent of 2h");
  await expect(estimate).toHaveValue("2:00");

  // A duration that does not parse is refused in place.
  const log = time.getByRole("form", { name: "Log time" });
  await log.getByLabel("Duration").fill("lots");
  await log.getByRole("button", { name: "Add time" }).click();
  await expect(log.getByRole("alert")).toContainText("Enter a duration");

  // Log time by hand.
  await log.getByLabel("Duration").fill("1h 30m");
  await log.getByLabel("Note (optional)").fill("Wireframes");
  await log.getByRole("button", { name: "Add time" }).click();
  await expect(panel.getByRole("listitem").filter({ hasText: "logged 1h 30m" })).toBeVisible();
  await expect(time.locator("[data-time-summary]")).toHaveText("1h 30m spent of 2h");
  await expect(time.locator("[data-time-entries] li")).toHaveCount(1);
  await expect(time.locator("[data-time-entries]")).toContainText("Wireframes");

  // Start the timer.
  await time.getByRole("button", { name: "Start timer" }).click();
  await expect(time.getByRole("button", { name: "Stop timer" })).toBeVisible();
  await expect(time.getByRole("timer")).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");

  // The card face shows the time against the estimate.
  await page.goto(boardUrl);
  await expect(card(page, "Backlog", first).locator("[data-time-pill]")).toHaveText(/1h 30m \/ 2h/);

  // On the second card the panel says where the timer runs; starting it here
  // stops the first one and logs its time there.
  panel = await openCard(page, second);
  const time2 = panel.getByRole("region", { name: "Time", exact: true });
  await expect(time2.locator("[data-timer-elsewhere]")).toContainText(first);
  await time2.getByRole("button", { name: "Start timer" }).click();
  await expect(time2.getByRole("button", { name: "Stop timer" })).toBeVisible();
  await expect(time2.locator("[data-time-entries]")).toContainText("Running");
  await time2.getByRole("button", { name: "Stop timer" }).click();
  await expect(panel.getByRole("listitem").filter({ hasText: /logged 1m with the timer/ })).toBeVisible();
  await expect(time2.getByRole("button", { name: "Start timer" })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.goto(boardUrl);
  panel = await openCard(page, first);
  const time3 = panel.getByRole("region", { name: "Time", exact: true });
  await expect(panel.getByRole("listitem").filter({ hasText: /logged 1m with the timer/ })).toBeVisible();
  await expect(time3.locator("[data-time-summary]")).toHaveText("1h 31m spent of 2h");

  // Delete the manual entry (asks first).
  await time3.getByRole("button", { name: /Delete time entry: 1h 30m by Marta Nowak/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(panel.getByRole("listitem").filter({ hasText: "removed 1h 30m logged by Marta Nowak" })).toBeVisible();
  await expect(time3.locator("[data-time-summary]")).toHaveText("1m spent of 2h");
  await page.keyboard.press("Escape");

  // The list view has a sortable Time column with a total under it.
  await page.goto(boardUrl);
  const view = page.getByRole("radiogroup", { name: "View" });
  await view.getByRole("radio", { name: "List" }).click();
  const table = page.getByRole("table", { name: "Cards on this board" });
  await expect(table.getByRole("row").filter({ hasText: first })).toContainText("1m / 2h");
  await expect(table.locator("[data-time-total]")).toContainText("Total");
  const timeHeader = table.getByRole("columnheader", { name: "Time", exact: true });
  await timeHeader.getByRole("button").click();
  await expect(timeHeader).toHaveAttribute("aria-sort", "ascending");
  expect(await axeViolations(page)).toEqual([]);
  // The view is remembered per browser: put it back for the next test.
  await view.getByRole("radio", { name: "Board" }).click();

  // The insights page sums the board up by column and by person.
  await page.goto(`${boardUrl}/insights`);
  const summary = page.getByRole("region", { name: "Time", exact: true });
  await expect(summary.getByTestId("time-estimate")).toHaveText(/h/);
  await expect(summary.getByRole("table", { name: "By column" })).toContainText("Backlog");
  await expect(summary.getByRole("table", { name: "By person" })).toContainText("Marta Nowak");
  expect(await axeViolations(page)).toEqual([]);
});

test("an observer sees the time read only", async ({ page, browser }) => {
  const stamp = String(Date.now() % 100000);
  const title = `Observed time ${stamp}`;
  const username = `olga${stamp}`;

  await loginAs(page, "admin");
  await page.goto("/admin/users");
  await page.locator("summary", { hasText: "Create user" }).click();
  const form = page.locator("form", { has: page.getByRole("heading", { name: "Create user" }) });
  await form.getByLabel("Username").fill(username);
  await form.getByLabel("Password").fill(PASSWORD);
  await form.locator('select[name="role"]').selectOption({ label: "Guest" });
  await form.getByLabel("Invite to board").selectOption({ label: "Website relaunch" });
  await form.getByLabel("Board role").selectOption({ label: "Observer" });
  await form.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("status")).toContainText("User created");

  await openDemoBoard(page);
  await addCard(page, title);
  const panel = await openCard(page, title);
  const time = panel.getByRole("region", { name: "Time", exact: true });
  const log = time.getByRole("form", { name: "Log time" });
  await log.getByLabel("Duration").fill("45m");
  await log.getByRole("button", { name: "Add time" }).click();
  await expect(time.locator("[data-time-summary]")).toHaveText("45m spent");

  const context = await browser.newContext();
  const observer = await context.newPage();
  await login(observer, username);
  await expect(observer).toHaveURL(/\/tasks$/);
  await openDemoBoard(observer);
  await expect(card(observer, "Backlog", title).locator("[data-time-pill]")).toHaveText(/45m/);
  await card(observer, "Backlog", title).getByRole("link").click();
  await observer.waitForURL(/\/cards\//);
  const view = observer.getByRole("dialog", { name: "Open card" });
  const readOnly = view.getByRole("region", { name: "Time", exact: true });
  await expect(readOnly.locator("[data-time-summary]")).toHaveText("45m spent");
  await expect(readOnly.locator("[data-time-estimate]")).toHaveText("No estimate");
  await expect(readOnly.locator("[data-time-entries]")).toContainText("Ada Admin");
  await expect(readOnly.getByRole("button")).toHaveCount(0);
  await expect(readOnly.getByRole("textbox")).toHaveCount(0);
  expect(await axeViolations(observer)).toEqual([]);
  await context.close();
});
