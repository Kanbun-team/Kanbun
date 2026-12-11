import { createServer, type Server } from "node:net";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { axeViolations, loginAs, openDemoBoard, toast } from "./helpers";

// Email to card settings: a board owner saves an IMAP mailbox, the password is
// never shown again, the connection test reports the failure, and turning on,
// off and deleting are audited. The e2e server runs with
// WEBHOOK_ALLOW_PRIVATE=1, so 127.0.0.1 is allowed; the port is one this test
// just closed, so nothing answers. Polling itself is covered by unit tests
// with a fake IMAP session (src/server/__tests__/email-to-card.test.ts).

async function closedPort(): Promise<number> {
  const server: Server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test("email to card: save a mailbox, test it, turn it on and off, delete it", async ({ page }) => {
  const port = await closedPort();
  const password = `pw-${Date.now()}-secret`;

  await loginAs(page, "admin");
  await openDemoBoard(page);
  const boardUrl = page.url();
  await page.goto(`${boardUrl}/settings`);

  const section = page.getByRole("region", { name: "Email to card" });
  const form = section.getByRole("form", { name: "Email to card" });

  // A host that is not a host name is refused.
  await form.getByLabel("IMAP server").fill("imap://example.com");
  await form.getByLabel("Username").fill("board@example.com");
  await form.getByLabel("Password").fill(password);
  await form.getByRole("button", { name: "Save mailbox" }).click();
  await expect(toast(page)).toContainText("Use the name or address of a public IMAP server.");

  await form.getByLabel("IMAP server").fill("127.0.0.1");
  await form.getByLabel("Encryption").selectOption({ label: "STARTTLS" });
  await expect(form.getByLabel("Port")).toHaveValue("143");
  await form.getByLabel("Port").fill(String(port));
  await form.getByLabel("Add cards to").selectOption({ label: "To do" });
  await expect(form.getByText("The mailbox starts switched off")).toBeVisible();
  await form.getByRole("button", { name: "Save mailbox" }).click();
  await expect(toast(page)).toContainText("Changes saved");

  // Saved, off, and the password is never sent back.
  await expect(section.getByText(`board@example.com @ 127.0.0.1:${port} / INBOX`)).toBeVisible();
  await expect(section.getByText("Off", { exact: true })).toBeVisible();
  await expect(form.getByLabel("Password")).toHaveValue("");
  await expect(form.getByText("A password is set. Leave empty to keep it.")).toBeVisible();
  expect(await page.content()).not.toContain(password);

  await section.getByRole("button", { name: "Test connection" }).click();
  await expect(toast(page)).toContainText("Connection failed:");

  const violations = await axeViolations(page);
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);

  await section.getByRole("button", { name: "Turn on" }).click();
  await expect(section.getByText("On", { exact: true })).toBeVisible();
  await section.getByRole("button", { name: "Turn off" }).click();
  await expect(section.getByText("Off", { exact: true })).toBeVisible();

  await page.goto("/admin/audit");
  const table = page.getByRole("table", { name: "Audit log" });
  await expect(table.getByRole("row").filter({ hasText: "Email to card mailbox added" }).first()).toContainText("board@example.com@127.0.0.1");
  await expect(table.getByRole("row").filter({ hasText: "Email to card connection tested" }).first()).toBeVisible();
  await expect(table.getByRole("row").filter({ hasText: "Email to card switched on" }).first()).toBeVisible();
  await expect(table.getByRole("row").filter({ hasText: "Email to card switched off" }).first()).toBeVisible();
  expect(await page.content()).not.toContain(password);

  // Delete, leaving the demo board as it was for the other specs.
  await page.goto(`${boardUrl}/settings`);
  await section.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(toast(page)).toContainText("Mailbox removed");
  await expect(section.getByRole("button", { name: "Test connection" })).toHaveCount(0);
});

// Sign-in with Google as far as it can go without Google: the browser leaves
// with the right request and comes back refused. The exchange of the code and
// polling with tokens are covered by src/server/__tests__/mail-oauth.test.ts.
test("email to card: sign in with Google, cancelled at Google", async ({ page }) => {
  let asked: URL | null = null;
  await page.route("https://accounts.google.com/**", async (route) => {
    asked = new URL(route.request().url());
    const back = new URL(asked.searchParams.get("redirect_uri")!);
    back.searchParams.set("error", "access_denied");
    back.searchParams.set("state", asked.searchParams.get("state")!);
    await route.fulfill({ contentType: "text/html", body: `<meta http-equiv="refresh" content="0;url=${back.toString().replace(/&/g, "&amp;")}">` });
  });

  await loginAs(page, "admin");
  await openDemoBoard(page);
  await page.goto(`${page.url()}/settings`);

  const section = page.getByRole("region", { name: "Email to card" });
  const form = section.getByRole("form", { name: "Email to card" });
  await form.getByLabel("Sign-in").selectOption({ label: "Google" });
  // No server or password to type: Google's own is used.
  await expect(form.getByLabel("IMAP server")).toHaveCount(0);
  await expect(form.getByLabel("Password")).toHaveCount(0);
  await form.getByLabel("Mailbox address").fill("board@example.com");

  const violations = await axeViolations(page);
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);

  await form.getByRole("button", { name: "Sign in with Google" }).click();
  await expect(section.getByRole("status")).toHaveText("Sign-in was cancelled. Nothing changed.");
  expect(asked!.searchParams.get("scope")).toBe("https://mail.google.com/");
  expect(asked!.searchParams.get("login_hint")).toBe("board@example.com");
  expect(asked!.searchParams.get("code_challenge_method")).toBe("S256");
  await expect(page).toHaveURL(/\/settings#email-to-card$/);
  await expect(section.getByRole("button", { name: "Test connection" })).toHaveCount(0);
});
