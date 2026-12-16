import { expect, test } from "@playwright/test";
import { axeViolations, loginAs } from "./helpers";

// SCIM provisioning through the real server: no session, only the instance's
// token (playwright.config.ts), and what an admin sees of it. The protocol is
// covered by unit tests (src/server/__tests__/scim.test.ts).

const TOKEN = "e2e-only-scim-token-not-for-production";

test("the identity provider creates and deactivates a guest", async ({ page, playwright, baseURL }) => {
  const idp = await playwright.request.newContext({
    baseURL,
    extraHTTPHeaders: { authorization: `Bearer ${TOKEN}`, "content-type": "application/scim+json" },
  });
  const anonymous = await playwright.request.newContext({ baseURL });
  // Answered by the endpoint, not redirected to the login page.
  expect((await anonymous.get("/api/scim/v2/Users", { maxRedirects: 0 })).status()).toBe(401);

  const userName = `grace.${Date.now()}@example.com`;
  const created = await idp.post("/api/scim/v2/Users", {
    data: JSON.stringify({ userName, displayName: "Grace Hopper", userType: "Guest", active: true }),
  });
  expect(created.status()).toBe(201);
  expect(created.headers()["content-type"]).toContain("application/scim+json");
  const { id } = await created.json();

  await loginAs(page, "admin");
  await page.goto("/admin/users");
  const row = page.getByRole("listitem").filter({ hasText: `@${userName.split("@")[0]}` });
  await expect(row.getByText("SCIM", { exact: true })).toBeVisible();
  await expect(row.locator("summary")).toContainText("Guest");
  await row.locator("summary").click();
  await expect(row.getByText(`manages this account as ${userName}`)).toBeVisible();
  const violations = await axeViolations(page);
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);

  const off = await idp.patch(`/api/scim/v2/Users/${id}`, {
    data: JSON.stringify({ Operations: [{ op: "Replace", path: "active", value: "False" }] }),
  });
  expect((await off.json()).active).toBe(false);
  await page.reload();
  await expect(row.getByText("Deactivated")).toBeVisible();

  expect((await idp.delete(`/api/scim/v2/Users/${id}`)).status()).toBe(204);
  await page.reload();
  await row.locator("summary").click();
  await expect(row.getByText("removed this account")).toBeVisible();

  await page.goto("/admin/audit");
  await expect(page.getByRole("row").filter({ hasText: userName.split("@")[0] }).first()).toContainText("scim");
  await Promise.all([idp.dispose(), anonymous.dispose()]);
});

test("a group's members join and leave the board it is linked to", async ({ page, playwright, baseURL }) => {
  const idp = await playwright.request.newContext({
    baseURL,
    extraHTTPHeaders: { authorization: `Bearer ${TOKEN}`, "content-type": "application/scim+json" },
  });
  const stamp = Date.now();
  const boardName = "Hiring";
  const groupName = `Marketing ${stamp}`;
  const post = async (path: string, data: object) => {
    const res = await idp.post(`/api/scim/v2${path}`, { data: JSON.stringify(data) });
    expect(res.status()).toBe(201);
    return (await res.json()).id as string;
  };
  const ada = await post("/Users", { userName: `ada.${stamp}`, displayName: `Ada ${stamp}` });
  const group = await post("/Groups", { displayName: groupName, members: [{ value: ada }] });

  await loginAs(page, "admin");
  const board = (await page.getByRole("link", { name: /Hiring/ }).first().getAttribute("href"))!;

  await page.goto("/admin/users");
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Groups" }).click();
  const section = page.getByRole("region", { name: groupName });
  await expect(section.getByText(`Ada ${stamp}`)).toBeVisible();
  await expect(section.getByText("Not linked to a board.")).toBeVisible();
  await section.getByRole("combobox", { name: "Board", exact: true }).selectOption({ label: boardName });
  await section.getByRole("combobox", { name: "Board role" }).selectOption("observer");
  await section.getByRole("button", { name: "Link to board" }).click();
  await expect(section.getByRole("combobox", { name: `Role of ${groupName} on ${boardName}` })).toHaveValue("observer");
  const violations = await axeViolations(page);
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);

  await page.goto(`${board}/settings`);
  const member = page.getByRole("listitem").filter({ hasText: `@ada.${stamp}` });
  await expect(member.getByText(`Through group: ${groupName}`)).toBeVisible();
  await expect(member.getByText("Observer", { exact: true })).toBeVisible();
  await expect(member.getByRole("button")).toHaveCount(0);

  const left = await idp.patch(`/api/scim/v2/Groups/${group}`, {
    data: JSON.stringify({ Operations: [{ op: "remove", path: `members[value eq "${ada}"]` }] }),
  });
  expect(left.status()).toBe(204);
  await page.reload();
  await expect(page.getByText(boardName).first()).toBeVisible();
  await expect(member).toHaveCount(0);

  await page.goto("/admin/groups");
  await section.getByRole("button", { name: "Unlink" }).click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Unlink" }).click();
  await expect(section.getByText("Not linked to a board.")).toBeVisible();
  await idp.dispose();
});
