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
