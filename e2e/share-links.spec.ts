import { expect, test, type Browser, type Page } from "@playwright/test";
import { axeViolations, loginAs, openDemoBoard, toast } from "./helpers";

// Read-only share links: a board owner turns the link on in the board header,
// and anyone with the URL sees the board without signing in.

async function confirm(page: Page, label: string) {
  await page.getByRole("alertdialog").getByRole("button", { name: label }).click();
}

/** A page in a fresh context: no session cookie, like a client or a TV. */
async function anonymous(browser: Browser) {
  const context = await browser.newContext();
  return { page: await context.newPage(), close: () => context.close() };
}

async function openShareDialog(page: Page) {
  await page.getByRole("button", { name: "Share link" }).click();
  const dialog = page.getByRole("dialog", { name: /Share link for Website relaunch/ });
  await expect(dialog).toBeVisible();
  // Leftovers from an earlier run.
  if (await dialog.getByRole("button", { name: "Turn off" }).isVisible()) {
    await dialog.getByRole("button", { name: "Turn off" }).click();
    await confirm(page, "Turn off");
    await expect(dialog.getByRole("button", { name: "Turn on link" })).toBeVisible();
  }
  return dialog;
}

test("owner turns on a link; anyone with it sees the board read only", async ({ page, browser }) => {
  await loginAs(page, "admin");
  await openDemoBoard(page);
  const dialog = await openShareDialog(page);
  await expect(dialog.getByLabel("Link expires")).toHaveValue("0");
  await dialog.getByRole("button", { name: "Turn on link" }).click();
  const field = dialog.getByRole("textbox", { name: "Share link (read only)" });
  await expect(field).toBeVisible();
  const url = await field.inputValue();
  expect(url).toMatch(/^http:\/\/localhost:\d+\/share\/ksh_[0-9a-f]{64}$/);
  await expect(dialog.getByRole("link", { name: "Open link" })).toHaveAttribute("href", url);
  await expect(dialog.getByRole("button", { name: /Copy: Share link/ })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog.getByText("Link is on")).toBeVisible();

  const viewer = await anonymous(browser);
  try {
    const res = await viewer.page.goto(url);
    expect(res?.status()).toBe(200);
    expect(res?.headers()["x-robots-tag"]).toBe("noindex, nofollow");
    expect(res?.headers()["referrer-policy"]).toBe("no-referrer");
    await expect(viewer.page).toHaveURL(url);
    await expect(viewer.page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex, nofollow/);
    await expect(viewer.page).toHaveTitle(/Website relaunch/);
    await expect(viewer.page.getByRole("heading", { level: 1, name: "Website relaunch" })).toBeVisible();
    await expect(viewer.page.getByText("Read only", { exact: true })).toBeVisible();
    const inProgress = viewer.page.getByRole("region", { name: "In progress", exact: true });
    await expect(inProgress).toBeVisible();
    const card = inProgress.locator("[data-card-id]").filter({ hasText: "Responsive navigation" });
    await expect(card).toBeVisible();
    // Priority is a pill in the tag row; the card edge stays neutral (DESIGN.md 4.1).
    await expect(card.locator('[data-priority="high"]')).toBeVisible();
    const edges = await card.locator("a").evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.borderLeftColor, s.borderTopColor, s.borderRightColor, s.borderBottomColor, s.borderLeftWidth];
    });
    expect(new Set(edges.slice(0, 4)).size).toBe(1);
    expect(edges[4]).toBe("1px");

    // Nothing to edit, and nothing about the people behind the board.
    await expect(viewer.page.getByRole("button", { name: /Add card/ })).toHaveCount(0);
    await expect(viewer.page.getByRole("link", { name: "Board settings" })).toHaveCount(0);
    const html = await viewer.page.content();
    expect(html).not.toMatch(/@example\.(com|org)/);
    expect(html).not.toContain("tomek");
    for (const scheme of ["light", "dark"] as const) {
      await viewer.page.emulateMedia({ colorScheme: scheme });
      await viewer.page.waitForTimeout(400);
      expect(await axeViolations(viewer.page), scheme).toEqual([]);
    }
    await viewer.page.emulateMedia({ colorScheme: null });

    // The card opens read only: description and checklist, no comments or edit controls.
    await card.locator("a").click();
    const detail = viewer.page.getByRole("dialog", { name: "Responsive navigation" });
    await expect(detail).toBeVisible();
    await expect(viewer.page).toHaveURL(/\?card=/);
    await expect(detail.getByText("Hamburger menu below")).toBeVisible();
    await expect(detail.getByText("Focus trap", { exact: true })).toBeVisible();
    await expect(detail.getByText("2/4")).toBeVisible();
    await expect(detail.getByText("Designs are in the Figma file")).toHaveCount(0);
    await expect(detail.getByRole("textbox")).toHaveCount(0);
    await expect(detail.getByRole("checkbox")).toHaveCount(0);
    expect(await axeViolations(viewer.page)).toEqual([]);
    await viewer.page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);
    await expect(viewer.page).toHaveURL(url);
  } finally {
    await viewer.close();
  }

  // New link: the old URL stops working at once.
  await dialog.getByRole("button", { name: "New link" }).click();
  await confirm(page, "New link");
  const second = await dialog.getByRole("textbox", { name: "Share link (read only)" }).inputValue();
  expect(second).not.toBe(url);
  const check = await anonymous(browser);
  try {
    expect((await check.page.goto(url))?.status()).toBe(404);
    await expect(check.page.getByRole("heading", { name: "This link does not work" })).toBeVisible();
    expect((await check.page.goto(second))?.status()).toBe(200);
  } finally {
    await check.close();
  }

  // Turn off: the link stops working at once.
  await dialog.getByRole("button", { name: "Done" }).click();
  await dialog.getByRole("button", { name: "Turn off" }).click();
  await confirm(page, "Turn off");
  await expect(toast(page)).toContainText("Share link turned off");
  await expect(dialog.getByRole("button", { name: "Turn on link" })).toBeVisible();
  const after = await anonymous(browser);
  try {
    expect((await after.page.goto(second))?.status()).toBe(404);
  } finally {
    await after.close();
  }

  // All three changes are in the audit log.
  await page.goto("/admin/audit");
  for (const label of ["Share link turned on", "Share link replaced", "Share link turned off"]) {
    await expect(page.getByText(label, { exact: true }).filter({ visible: true }).first()).toBeVisible();
  }
});

test("board members who are not owners have no share link control", async ({ page }) => {
  await loginAs(page, "tomek");
  await openDemoBoard(page);
  await expect(page.getByRole("button", { name: "Calendar feed" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Share link" })).toHaveCount(0);
});

test("an unknown share link is a 404 that is not indexed", async ({ browser, baseURL }) => {
  const viewer = await anonymous(browser);
  try {
    const res = await viewer.page.goto(`${baseURL}/share/ksh_${"0".repeat(64)}`);
    expect(res?.status()).toBe(404);
    expect(res?.headers()["x-robots-tag"]).toBe("noindex, nofollow");
    await expect(viewer.page.getByRole("heading", { name: "This link does not work" })).toBeVisible();
    expect(await axeViolations(viewer.page)).toEqual([]);
  } finally {
    await viewer.close();
  }
});
