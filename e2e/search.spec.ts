import { expect, test, type Page } from "@playwright/test";
import { axeViolations, card, column, loginAs, openDemoBoard, toast } from "./helpers";

function palette(page: Page) {
  return page.getByRole("dialog", { name: "Search and commands" });
}

async function openPalette(page: Page, key = "Control+K") {
  // The shortcut listener exists only after hydration: press again until it opens.
  await expect(async () => {
    if (!(await palette(page).isVisible())) await page.keyboard.press(key);
    await expect(palette(page)).toBeVisible({ timeout: 1000 });
  }).toPass();
  const input = palette(page).getByRole("textbox", { name: "Search boards, cards and comments" });
  await expect(input).toBeFocused();
  return input;
}

/** Moves the palette's virtual focus to `option` with the arrow keys. */
async function highlight(page: Page, option: ReturnType<Page["getByRole"]>) {
  const input = palette(page).getByRole("textbox");
  const id = await option.getAttribute("id");
  for (let i = 0; i < 10 && (await input.getAttribute("aria-activedescendant")) !== id; i++) {
    await page.keyboard.press("ArrowDown");
  }
  await expect(input).toHaveAttribute("aria-activedescendant", id!);
}

async function addCard(page: Page, columnName: string, title: string) {
  const col = column(page, columnName);
  await col.getByRole("button", { name: "Add card" }).click();
  await col.getByPlaceholder("Title").fill(title);
  await col.getByPlaceholder("Title").press("Enter");
  await expect(card(page, columnName, title)).toBeVisible();
}

test("Ctrl+K and Meta+K open the palette; Enter opens the top card", async ({ page }) => {
  await loginAs(page, "admin");

  await openPalette(page, "Meta+K");
  await page.keyboard.press("Escape");
  await expect(palette(page)).toHaveCount(0);

  const input = await openPalette(page);
  await input.fill("navigation");
  const option = palette(page).getByRole("option", { name: /Responsive navigation/ });
  await expect(option).toBeVisible();
  await expect(palette(page).getByRole("option").first()).toContainText("Responsive navigation");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/tasks\/[^/]+\/cards\/[^/]+$/);
  await expect(page.getByRole("heading", { name: "Responsive navigation" }).first()).toBeVisible();
});

test("the nav button opens the palette and arrows pick an action", async ({ page }) => {
  await loginAs(page, "admin");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const input = palette(page).getByRole("textbox");
  await expect(input).toBeFocused();
  await expect(palette(page).getByText("Type a word from a board name")).toBeVisible();
  await input.pressSequentially("trash");
  const action = palette(page).getByRole("option", { name: "Open Trash" });
  await expect(action).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await expect(input).toHaveAttribute("aria-activedescendant", (await action.getAttribute("id"))!);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/trash$/);
});

test("comments are searched and the match is highlighted", async ({ page }) => {
  await loginAs(page, "admin");
  const input = await openPalette(page);
  await input.fill("figma");
  const option = palette(page).getByRole("option", { name: /Responsive navigation/ });
  await expect(option).toBeVisible();
  await expect(option.locator("mark")).toHaveText("Figma");
});

test("matches Polish words typed without diacritics", async ({ page }) => {
  await loginAs(page, "admin");
  await openDemoBoard(page);
  const stamp = Date.now();
  const title = `Wdrożenie źródeł ${stamp}`;
  await addCard(page, "To do", title);

  const input = await openPalette(page);
  await input.fill(`wdrozenie zrodel ${stamp}`);
  await expect(palette(page).getByRole("option", { name: new RegExp(title) })).toBeVisible();
});

test("no results, and a board name match", async ({ page }) => {
  await loginAs(page, "admin");
  const input = await openPalette(page);
  await input.fill("qqqxyzzy");
  await expect(palette(page).getByText('Nothing matches "qqqxyzzy"')).toBeVisible();
  await input.fill("mobile");
  await palette(page).getByRole("option", { name: "Mobile app" }).click();
  await expect(page).toHaveURL(/\/tasks\/[^/]+$/);
  await expect(page.getByRole("region", { name: "To do" })).toBeVisible();
});

test("search follows trash: deleted cards disappear and come back on undo", async ({ page }) => {
  await loginAs(page, "admin");
  await openDemoBoard(page);
  const stamp = Date.now();
  const title = `Trash search ${stamp}`;
  await addCard(page, "Backlog", title);
  await card(page, "Backlog", title).getByRole("link").click();
  await page.getByLabel("Write a comment").fill(`Remember the zebracrossing${stamp}`);
  await page.getByRole("button", { name: "Post comment" }).click();
  await expect(page.getByText(`zebracrossing${stamp}`)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/tasks\/[^/]+$/);

  let input = await openPalette(page);
  await input.fill(`zebracrossing${stamp}`);
  await expect(palette(page).getByRole("option", { name: new RegExp(title) })).toBeVisible();
  await page.keyboard.press("Escape");

  await card(page, "Backlog", title).getByRole("link").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete card" }).click();
  await expect(toast(page)).toContainText("Card deleted");

  input = await openPalette(page);
  await input.fill(`zebracrossing${stamp}`);
  await expect(palette(page).getByText("Nothing matches")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(card(page, "Backlog", title)).toBeVisible();
  input = await openPalette(page);
  await input.fill(`zebracrossing${stamp}`);
  await expect(palette(page).getByRole("option", { name: new RegExp(title) })).toBeVisible();
});

test("members only find cards on their own boards", async ({ page, browser }) => {
  await loginAs(page, "admin");
  await page.getByRole("link", { name: /Mobile app/ }).first().click();
  await page.waitForURL(/\/tasks\/[^/]+$/);
  const stamp = Date.now();
  const title = `Private roadmap ${stamp}`;
  await addCard(page, "To do", title);

  let input = await openPalette(page);
  await input.fill(`roadmap ${stamp}`);
  await expect(palette(page).getByRole("option", { name: new RegExp(title) })).toBeVisible();

  const julia = await browser.newPage();
  await loginAs(julia, "julia");
  input = await openPalette(julia);
  await input.fill(`roadmap ${stamp}`);
  await expect(palette(julia).getByText("Nothing matches")).toBeVisible();
  await expect(palette(julia).getByRole("option", { name: new RegExp(title) })).toHaveCount(0);
  await input.fill("mobile");
  await expect(palette(julia).getByText("Nothing matches")).toBeVisible();
  // Julia is a member of Website relaunch, so its cards are found.
  await input.fill("navigation");
  await expect(palette(julia).getByRole("option", { name: /Responsive navigation/ })).toBeVisible();
  await julia.close();
});

test("card actions for the open card: move, assign to me, priority", async ({ page }) => {
  await loginAs(page, "admin");
  await openDemoBoard(page);
  const title = `Palette card ${Date.now()}`;
  await addCard(page, "To do", title);
  await page.keyboard.press("Escape");
  await card(page, "To do", title).getByRole("link").click();
  await page.waitForURL(/\/cards\//);

  let input = await openPalette(page);
  const section = palette(page).getByRole("group", { name: `Card: ${title}` });
  await expect(section.getByRole("option", { name: "Move to Review" })).toBeVisible();
  await expect(section.getByRole("option", { name: "Move to To do" })).toHaveCount(0);
  await expect(section.getByRole("option", { name: "Open card" })).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
  await section.getByRole("option", { name: "Move to Review" }).click();
  await expect(toast(page)).toContainText(`Moved "${title}" to Review`);
  await expect(palette(page)).toHaveCount(0);

  input = await openPalette(page);
  await input.pressSequentially("assign to me");
  const assign = palette(page).getByRole("option", { name: "Assign to me" });
  await expect(assign).toBeVisible();
  await assign.click();
  await expect(toast(page)).toContainText(`"${title}" is assigned to you`);

  input = await openPalette(page);
  await input.pressSequentially("priority crit");
  await palette(page).getByRole("option", { name: "Set priority: Critical" }).click();
  await expect(toast(page)).toContainText(`Priority of "${title}" set to Critical`);

  // The palette reflects the new state: already assigned, already critical.
  await openPalette(page);
  await expect(palette(page).getByRole("option", { name: "Remove me from assignees" })).toBeVisible();
  await expect(palette(page).getByRole("option", { name: "Set priority: Critical" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(palette(page)).toHaveCount(0);
  // Focus is back in the card panel, so Escape closes it.
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest('[role="dialog"]')?.getAttribute("aria-label") ?? null))
    .toBe("Open card");

  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/tasks\/[^/]+$/);
  const face = card(page, "Review", title);
  await expect(face).toBeVisible();
  await expect(face).toContainText("Critical");
});

test("right arrow on a card result shows its actions, Escape goes back", async ({ page }) => {
  await loginAs(page, "admin");
  await openDemoBoard(page);
  const stamp = Date.now();
  const title = `Arrow card ${stamp}`;
  await addCard(page, "To do", title);
  await page.keyboard.press("Escape");
  await page.goto("/tasks");

  const input = await openPalette(page);
  await input.fill(`arrow card ${stamp}`);
  await expect(palette(page).getByRole("option").first()).toContainText(title);
  await expect(palette(page).getByText("shows the actions of the highlighted card")).toBeVisible();
  await highlight(page, palette(page).getByRole("option", { name: new RegExp(title) }));
  await page.keyboard.press("ArrowRight");
  const scoped = palette(page).getByRole("textbox", { name: `Actions for ${title}` });
  await expect(scoped).toBeFocused();
  await expect(palette(page).getByRole("option", { name: "Open card" })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  // Escape returns to the search instead of closing.
  await page.keyboard.press("Escape");
  await expect(palette(page)).toBeVisible();
  const search = palette(page).getByRole("textbox", { name: "Search boards, cards and comments" });
  await expect(search).toBeFocused();

  await search.fill(`arrow card ${stamp}`);
  await highlight(page, palette(page).getByRole("option", { name: new RegExp(title) }));
  await page.keyboard.press("ArrowRight");
  await expect(scoped).toBeFocused();
  await scoped.pressSequentially("done");
  await expect(palette(page).getByRole("option")).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(toast(page)).toContainText(`Moved "${title}" to Done`);

  await openDemoBoard(page);
  await expect(card(page, "Done", title)).toBeVisible();
});

test("new card on the current board from the palette", async ({ page }) => {
  await loginAs(page, "admin");
  await openDemoBoard(page);
  const input = await openPalette(page);
  await input.pressSequentially("new card");
  await page.keyboard.press("ArrowDown");
  await expect(palette(page).getByRole("option", { name: "New card on Website relaunch" })).toBeVisible();
  await palette(page).getByRole("option", { name: "New card on Website relaunch" }).click();
  const titleInput = palette(page).getByRole("textbox", { name: "Title of the new card" });
  await expect(titleInput).toBeFocused();
  await expect(palette(page).getByText("Enter adds the card to Backlog and opens it.")).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  const title = `From the palette ${Date.now()}`;
  await titleInput.fill(title);
  await titleInput.press("Enter");
  await expect(page).toHaveURL(/\/cards\//);
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card(page, "Backlog", title)).toBeVisible();
});

/** Types into the palette, moves the virtual focus to `name` and runs it with Enter. */
async function runOption(page: Page, filter: string, name: string | RegExp) {
  const input = palette(page).getByRole("textbox").first();
  await input.fill("");
  await input.pressSequentially(filter);
  const option = palette(page).getByRole("option", typeof name === "string" ? { name, exact: true } : { name });
  await expect(option).toBeVisible();
  // React Aria may highlight the first match by itself while we type: steer
  // from wherever the highlight is, up or down, until it is on the option.
  const target = await option.getAttribute("id");
  await expect(async () => {
    const ids = await palette(page).getByRole("option").evaluateAll((els) => els.map((el) => el.id));
    const active = await input.getAttribute("aria-activedescendant");
    if (active !== target) {
      const from = active ? ids.indexOf(active) : -1;
      await page.keyboard.press(from < ids.indexOf(target!) ? "ArrowDown" : "ArrowUp");
    }
    expect(await input.getAttribute("aria-activedescendant")).toBe(target);
  }).toPass({ timeout: 5000 });
  await page.keyboard.press("Enter");
}

test("open card from the keyboard: deadline, tags, assignees, watch, trash with undo", async ({ page }) => {
  await loginAs(page, "admin");
  await openDemoBoard(page);
  const title = `Palette more ${Date.now()}`;
  await addCard(page, "To do", title);
  await page.keyboard.press("Escape");
  await card(page, "To do", title).getByRole("link").click();
  await page.waitForURL(/\/cards\//);
  const cardUrl = page.url();

  // Deadline: the shared date picker, inside the palette.
  await openPalette(page);
  await runOption(page, "deadline", "Set deadline");
  const picker = palette(page);
  await expect(picker.getByRole("heading", { name: `Deadline for ${title}` })).toBeVisible();
  await expect(picker.getByRole("button", { name: /^Today/ })).toBeFocused();
  await expect(picker.getByRole("button", { name: "Back to search" })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await page.keyboard.press("Tab");
  await expect(picker.getByRole("button", { name: /^Tomorrow/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(toast(page)).toContainText(`Deadline of "${title}" set to`);
  await expect(palette(page)).toHaveCount(0);

  // Escape in the picker goes back to the search, then the deadline is cleared.
  await openPalette(page);
  await runOption(page, "deadline", "Change deadline");
  await expect(palette(page).getByRole("button", { name: /^Tomorrow/ })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  const search = palette(page).getByRole("textbox", { name: "Search boards, cards and comments" });
  await expect(search).toBeFocused();
  await runOption(page, "clear deadline", "Clear deadline");
  await expect(toast(page)).toContainText(`Deadline of "${title}" cleared`);

  // Tags: a filterable list of the board's tags.
  await openPalette(page);
  await runOption(page, "tags", "Add or remove tags");
  const tagsInput = palette(page).getByRole("textbox", { name: `Tags for ${title}` });
  await expect(tagsInput).toBeFocused();
  await expect(palette(page).getByRole("option", { name: "Add tag Design" })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await runOption(page, "bug", "Add tag Bug");
  await expect(toast(page)).toContainText(`Tag Bug added to "${title}"`);
  await openPalette(page);
  await runOption(page, "tags", "Add or remove tags");
  // Tags already on the card come first.
  await expect(palette(page).getByRole("option").first()).toHaveAccessibleName("Remove tag Bug");
  // Backspace in the empty filter goes back to the search.
  await page.keyboard.press("Backspace");
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");

  // Someone else as assignee, found by name or username.
  await openPalette(page);
  await runOption(page, "assignees", "Change assignees");
  await expect(palette(page).getByRole("textbox", { name: `Assignees for ${title}` })).toBeFocused();
  expect(await axeViolations(page)).toEqual([]);
  await runOption(page, "julia", "Assign Julia Kowalczyk");
  await expect(toast(page)).toContainText(`Julia Kowalczyk is assigned to "${title}"`);
  await openPalette(page);
  await runOption(page, "assignees", "Change assignees");
  await expect(palette(page).getByRole("option").first()).toHaveAccessibleName("Unassign Julia Kowalczyk");
  await runOption(page, "tomek", "Assign Tomek Wiśniewski");
  await expect(toast(page)).toContainText(`Tomek Wiśniewski is assigned to "${title}"`);

  // Watch: the creator watches the card, so the palette offers to stop.
  await openPalette(page);
  await runOption(page, "watch", "Stop watching card");
  await expect(toast(page)).toContainText("You stopped watching this card");
  const panel = page.getByRole("dialog", { name: "Open card" });
  await expect(panel.getByRole("button", { name: "Watch", exact: true })).toBeVisible();
  await openPalette(page);
  await runOption(page, "watch", "Watch card");
  await expect(toast(page)).toContainText("You are watching this card");
  await expect(panel.getByRole("button", { name: "Watching" })).toBeVisible();

  // Trash the open card: the board shows, and Undo brings the card back.
  await openPalette(page);
  await runOption(page, "trash", "Move card to trash");
  await expect(toast(page)).toContainText("Card deleted");
  await expect(page).toHaveURL(/\/tasks\/[^/]+$/);
  await expect(card(page, "To do", title)).toHaveCount(0);
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText("Restored");
  const face = card(page, "To do", title);
  await expect(face).toBeVisible();
  await expect(face).toContainText("Bug");
  await page.goto(cardUrl);
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
});

test("right arrow on a card result: copy link, sub-views return to the card, trash with undo", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await loginAs(page, "admin");
  await openDemoBoard(page);
  const stamp = Date.now();
  const title = `Arrow more ${stamp}`;
  await addCard(page, "To do", title);
  await page.keyboard.press("Escape");

  async function cardActions() {
    const input = await openPalette(page);
    await input.fill(`arrow more ${stamp}`);
    await highlight(page, palette(page).getByRole("option", { name: new RegExp(title) }));
    await page.keyboard.press("ArrowRight");
    await expect(palette(page).getByRole("textbox", { name: `Actions for ${title}` })).toBeFocused();
  }

  await cardActions();
  await runOption(page, "copy", "Copy card link");
  await expect(toast(page)).toContainText(`Link to "${title}" copied`);
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toMatch(/^http:\/\/localhost:\d+\/tasks\/[^/]+\/cards\/[^/]+$/);

  // A sub-view opened from the card's actions goes back to them.
  await cardActions();
  await runOption(page, "assignees", "Change assignees");
  await expect(palette(page).getByRole("button", { name: "Back to card actions" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette(page).getByRole("textbox", { name: `Actions for ${title}` })).toBeFocused();
  await runOption(page, "deadline", "Set deadline");
  await page.keyboard.press("Backspace");
  await expect(palette(page).getByRole("textbox", { name: `Actions for ${title}` })).toBeFocused();

  await runOption(page, "trash", "Move card to trash");
  await expect(toast(page)).toContainText("Card deleted");
  await expect(card(page, "To do", title)).toHaveCount(0);
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(card(page, "To do", title)).toBeVisible();

  await page.goto(link);
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
});

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`palette accessibility (${colorScheme})`, () => {
    test.use({ colorScheme });

    test("open palette passes axe", async ({ page }) => {
      await loginAs(page, "admin");
      await openPalette(page);
      expect(await axeViolations(page)).toEqual([]);
      await palette(page).getByRole("textbox").fill("figma");
      await expect(palette(page).getByRole("option", { name: /Responsive navigation/ })).toBeVisible();
      expect(await axeViolations(page)).toEqual([]);
    });

    for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      test(`card sub-views pass axe at ${size.width}px`, async ({ page }, testInfo) => {
        await page.setViewportSize(size);
        await loginAs(page, "admin");
        await page.goto("/tasks");
        await page.getByRole("link", { name: /Website relaunch/ }).first().click();
        await page.waitForURL(/\/tasks\/[^/]+$/);
        // The demo card with tags and assignees, opened by its link.
        const input = await openPalette(page);
        await input.fill("figma");
        await highlight(page, palette(page).getByRole("option", { name: /Responsive navigation/ }));
        await page.keyboard.press("ArrowRight");
        const views: [string, string | RegExp][] = [
          ["deadline", /^(Set|Change) deadline$/],
          ["tags", "Add or remove tags"],
          ["assignees", "Change assignees"],
        ];
        for (const [filter, name] of views) {
          await runOption(page, filter, name);
          expect(await axeViolations(page)).toEqual([]);
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
          await testInfo.attach(`palette-${filter}-${colorScheme}-${size.width}`, {
            body: await palette(page).screenshot(),
            contentType: "image/png",
          });
          await page.keyboard.press("Escape");
          await expect(palette(page).getByRole("textbox", { name: /^Actions for / })).toBeFocused();
        }
      });
    }
  });
}
