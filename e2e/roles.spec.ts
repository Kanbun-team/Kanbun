import { expect, test } from "@playwright/test";
import { card, column, login, loginAs, openDemoBoard, PASSWORD } from "./helpers";

// Observer and guest roles (docs/ROLES.md): an admin creates a guest invited
// to one board as an observer; the guest sees only that board, read only,
// and can comment. A board owner turns a member into an observer and back.

test("a guest observer sees only their board, read only, and can comment", async ({ page, browser }) => {
  const username = `clara${Date.now() % 100000}`;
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

  const guest = await browser.newPage();
  await login(guest, username);
  await expect(guest).toHaveURL(/\/tasks$/);
  // Only the board they were invited to, and no way to create boards.
  await expect(guest.getByRole("link", { name: /Website relaunch/ }).first()).toBeVisible();
  await expect(guest.getByRole("link", { name: /Hiring/ })).toHaveCount(0);
  await expect(guest.getByRole("button", { name: "New board" })).toHaveCount(0);

  await openDemoBoard(guest);
  await expect(guest.getByText("Observer", { exact: true })).toBeVisible();
  await expect(column(guest, "To do").getByRole("button", { name: "Add card" })).toHaveCount(0);
  await expect(guest.getByRole("link", { name: "Board settings" })).toHaveCount(0);

  await card(guest, "In progress", "Migrate blog to MDX").getByRole("link").click();
  await guest.waitForURL(/\/cards\//);
  const panel = guest.getByRole("dialog", { name: "Open card" });
  await expect(panel.getByRole("heading", { name: "Migrate blog to MDX", level: 1 })).toBeVisible();
  await expect(panel.getByRole("note").filter({ hasText: "observer" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Delete card" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Archive card" })).toHaveCount(0);

  const text = `Looks good to the client ${Date.now()}`;
  await panel.getByLabel("Write a comment").fill(text);
  await panel.getByRole("button", { name: "Post comment" }).click();
  await expect(panel.getByRole("listitem").filter({ hasText: text })).toBeVisible();

  // The rest of the instance stays out of reach.
  await guest.goto("/admin/users");
  await expect(guest).toHaveURL(/\/tasks$/);
  await guest.close();
});

test("a board owner turns a member into an observer and back", async ({ page, browser }) => {
  await loginAs(page, "marta");
  await openDemoBoard(page);
  const boardUrl = page.url();
  await page.goto(`${boardUrl}/settings`);
  const role = page.getByLabel("Board role for Julia Kowalczyk");
  const row = page.getByRole("listitem").filter({ has: role });
  await role.selectOption({ label: "Observer" });
  await row.getByRole("button", { name: "Change" }).click();
  await expect(page.getByRole("status")).toContainText("Changes saved");

  const julia = await browser.newPage();
  await loginAs(julia, "julia");
  await julia.goto(boardUrl);
  await expect(julia.getByText("Observer", { exact: true })).toBeVisible();
  await expect(column(julia, "To do").getByRole("button", { name: "Add card" })).toHaveCount(0);

  await page.reload();
  await page.getByLabel("Board role for Julia Kowalczyk").selectOption({ label: "Member" });
  await row.getByRole("button", { name: "Change" }).click();
  await expect(page.getByRole("status")).toContainText("Changes saved");
  await julia.reload();
  await expect(column(julia, "To do").getByRole("button", { name: "Add card" })).toBeVisible();
  await julia.close();
});
