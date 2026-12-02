import { expect, request as playwrightRequest, test, type Locator, type Page } from "@playwright/test";
import { axeViolations, loginAs, openDemoBoard, toast } from "./helpers";

// iCal subscription feeds: the personal feed in settings and a board's feed
// from the board header. Feeds are fetched without a session, the way a
// calendar app does.

async function fetchFeed(url: string) {
  // A fresh context: no session cookie, like Apple Calendar or Outlook.
  const ctx = await playwrightRequest.newContext();
  try {
    const res = await ctx.get(url);
    return { status: res.status(), type: res.headers()["content-type"], body: await res.text() };
  } finally {
    await ctx.dispose();
  }
}

async function feedUrls(scope: Page | Locator) {
  const https = await scope.getByRole("textbox", { name: "Web address (https)" }).inputValue();
  const webcal = await scope.getByRole("textbox", { name: "Address for calendar apps (webcal)" }).inputValue();
  return { https, webcal };
}

async function confirm(page: Page, label: string) {
  await page.getByRole("alertdialog").getByRole("button", { name: label }).click();
}

test.beforeEach(async ({ page }) => {
  await loginAs(page, "admin");
});

test("personal feed: create, subscribe without a session, replace and turn off", async ({ page }) => {
  await page.goto("/settings");
  const section = page.getByRole("region", { name: "Calendar feed" });
  await expect(section).toBeVisible();
  // Leftovers from an earlier run.
  if (await section.getByRole("button", { name: "Turn off" }).isVisible()) {
    await section.getByRole("button", { name: "Turn off" }).click();
    await confirm(page, "Turn off");
    await expect(section.getByRole("button", { name: "Create feed address" })).toBeVisible();
  }

  await section.getByRole("button", { name: "Create feed address" }).click();
  const first = await feedUrls(section);
  expect(first.https).toMatch(/^http:\/\/localhost:\d+\/api\/calendar\/kcal_[0-9a-f]{64}\.ics$/);
  expect(first.webcal).toBe(first.https.replace(/^http:/, "webcal:"));
  await expect(section.getByRole("link", { name: "Open in calendar app" })).toHaveAttribute("href", first.webcal);
  await expect(section.getByRole("button", { name: /Copy: Web address/ })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  const feed = await fetchFeed(first.https);
  expect(feed.status).toBe(200);
  expect(feed.type).toBe("text/calendar; charset=utf-8");
  expect(feed.body).toMatch(/^BEGIN:VCALENDAR\r\n/);
  expect(feed.body).toContain("X-WR-CALNAME:Kanbun: my deadlines");
  expect(feed.body).not.toMatch(/@example\.(com|org)/);

  await section.getByRole("button", { name: "Done" }).click();
  await expect(section.getByText("Feed is on")).toBeVisible();

  await section.getByRole("button", { name: "New address" }).click();
  await confirm(page, "New address");
  const second = await feedUrls(section);
  expect(second.https).not.toBe(first.https);
  expect((await fetchFeed(first.https)).status).toBe(404);
  expect((await fetchFeed(second.https)).status).toBe(200);

  await section.getByRole("button", { name: "Done" }).click();
  await section.getByRole("button", { name: "Turn off" }).click();
  await confirm(page, "Turn off");
  await expect(toast(page)).toContainText("Calendar feed turned off");
  await expect(section.getByRole("button", { name: "Create feed address" })).toBeVisible();
  expect((await fetchFeed(second.https)).status).toBe(404);

  // Both changes are in the audit log.
  await page.goto("/admin/audit");
  // (The action filter lists the same names as hidden options.)
  await expect(page.getByText("Calendar feed created", { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText("Calendar feed turned off", { exact: true }).filter({ visible: true }).first()).toBeVisible();
});

test("board feed from the board header lists the board's deadlines", async ({ page }) => {
  await openDemoBoard(page);
  await page.getByRole("button", { name: "Calendar feed" }).click();
  const dialog = page.getByRole("dialog", { name: /Calendar feed for Website relaunch/ });
  await expect(dialog).toBeVisible();
  if (await dialog.getByRole("button", { name: "Turn off" }).isVisible()) {
    await dialog.getByRole("button", { name: "Turn off" }).click();
    await confirm(page, "Turn off");
    await expect(dialog.getByRole("button", { name: "Create feed address" })).toBeVisible();
  }
  await dialog.getByRole("button", { name: "Create feed address" }).click();
  const { https } = await feedUrls(dialog);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // Let the 120ms color transitions finish before measuring contrast.
    await page.waitForTimeout(400);
    expect(await axeViolations(page), scheme).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: null });

  const feed = await fetchFeed(https);
  expect(feed.status).toBe(200);
  expect(feed.body).toContain("X-WR-CALNAME:Kanbun: Website relaunch");
  expect(feed.body).toMatch(/BEGIN:VEVENT\r\n/);
  expect(feed.body).toMatch(/DTSTART;VALUE=DATE:\d{8}\r\n/);
  expect(feed.body.replace(/\r\n /g, "")).toMatch(/URL;VALUE=URI:http:\/\/localhost:\d+\/tasks\/[^/]+\/cards\//);

  await dialog.getByRole("button", { name: "Done" }).click();
  await dialog.getByRole("button", { name: "Turn off" }).click();
  await confirm(page, "Turn off");
  await expect(dialog.getByRole("button", { name: "Create feed address" })).toBeVisible();
  expect((await fetchFeed(https)).status).toBe(404);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
});

test("an unknown feed URL is a plain 404", async () => {
  const res = await fetchFeed(`http://localhost:${process.env.E2E_PORT ?? 3456}/api/calendar/kcal_${"0".repeat(64)}.ics`);
  expect(res.status).toBe(404);
  expect(res.body).toBe("Not found.\n");
});
