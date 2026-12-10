import { expect, test } from "@playwright/test";
import { axeViolations, loginAs, openDemoBoard, toast } from "./helpers";

// The board's own email address: an owner creates it in board settings, a
// message posted to the endpoint (as a mail server would) becomes a card, and
// a deleted address takes no more mail. The instance's inbound domain and
// secret are set in playwright.config.ts. The services' formats are covered
// by unit tests (src/server/__tests__/inbound-email.test.ts).

const SECRET = "e2e-only-inbound-secret-not-for-production";

test("email address: create it, mail it, delete it", async ({ page, playwright, baseURL }) => {
  await loginAs(page, "admin");
  await openDemoBoard(page);
  const boardUrl = page.url();
  await page.goto(`${boardUrl}/settings`);

  const section = page.getByRole("region", { name: "Email address" });
  await section.getByLabel("Add cards to").selectOption({ label: "To do" });
  await section.getByRole("button", { name: "Create address" }).click();
  await expect(toast(page)).toContainText("Address created");
  const field = section.getByRole("textbox", { name: "Address of this board" });
  await expect(field).toHaveValue(/^card-[a-z2-7]{20}@in\.example\.com$/);
  const address = await field.inputValue();

  const violations = await axeViolations(page);
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);

  // No session, only the instance's secret.
  const mail = await playwright.request.newContext({ baseURL });
  const subject = `Mailed in ${Date.now()}`;
  const send = (secret: string) =>
    mail.post("/api/inbound/email/raw", {
      headers: { authorization: `Bearer ${secret}`, "content-type": "message/rfc822" },
      data: [`From: Ada <ada@example.com>`, `To: ${address}`, `Subject: ${subject}`, `Message-ID: <${Date.now()}@e2e>`, "", "Hello."].join(
        "\r\n"
      ),
      maxRedirects: 0,
    });
  expect((await send("not-the-secret")).status()).toBe(401);
  const taken = await send(SECRET);
  expect(taken.status()).toBe(200);
  expect(await taken.json()).toEqual({ created: 1, duplicate: 0, ignored: 0 });

  await page.goto(boardUrl);
  await expect(page.getByText(subject)).toBeVisible();

  await page.goto(`${boardUrl}/settings`);
  await section.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(toast(page)).toContainText("Address removed");
  expect(await (await send(SECRET)).json()).toEqual({ created: 0, duplicate: 0, ignored: 1 });
  await mail.dispose();
});
