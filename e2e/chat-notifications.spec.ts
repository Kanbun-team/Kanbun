import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { axeViolations, card, column, loginAs, openDemoBoard, toast } from "./helpers";

// Chat notifications: a board owner adds a Slack, Discord or Mattermost
// incoming webhook in board settings. The e2e server runs with
// WEBHOOK_ALLOW_PRIVATE=1, so this test's own HTTP server on localhost stands
// in for the chat service.

type Received = { path: string; body: Record<string, unknown> };

async function receiver() {
  const received: Received[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      try {
        received.push({ path: req.url ?? "", body: JSON.parse(body) });
      } catch {
        received.push({ path: req.url ?? "", body: {} });
      }
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return { received, port, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function addCard(page: Page, columnName: string, title: string) {
  const col = column(page, columnName);
  await col.getByRole("button", { name: "Add card" }).click();
  await col.getByPlaceholder("Title").fill(title);
  await col.getByPlaceholder("Title").press("Enter");
  await expect(card(page, columnName, title)).toBeVisible();
  await page.keyboard.press("Escape");
}

test("chat notifications: add, test, receive card events, edit, turn off and delete", async ({ page }) => {
  const chat = await receiver();
  const secretPath = `/services/T0001/B0001/secret${Date.now()}TAIL`;
  const url = `http://127.0.0.1:${chat.port}${secretPath}`;
  const title = `Chatty ${Date.now()}`;

  try {
    await loginAs(page, "admin");
    await openDemoBoard(page);
    const boardUrl = page.url();
    await page.goto(`${boardUrl}/settings`);

    const section = page.getByRole("region", { name: "Chat notifications" });
    await expect(section.getByText("No chat notifications yet.")).toBeVisible();
    const add = section.getByRole("form", { name: "Add chat notification" });

    // Wrong URLs are refused.
    await add.getByLabel("Incoming webhook URL").fill("ftp://example.com/x");
    await add.getByRole("button", { name: "Add chat notification" }).click();
    await expect(toast(page)).toContainText("Use a public http or https address.");

    await add.getByLabel("Chat service").selectOption({ label: "Slack" });
    await add.getByLabel("Label (optional)").fill("#launch");
    await add.getByLabel("Incoming webhook URL").fill(url);
    await add.getByRole("checkbox", { name: "Deadline approaching" }).uncheck();
    await add.getByRole("button", { name: "Add chat notification" }).click();
    await expect(toast(page)).toContainText("Chat notification added");

    // Only the end of the URL is shown again, never the URL itself.
    const item = section.getByRole("listitem").filter({ hasText: "#launch" });
    await expect(item).toBeVisible();
    await expect(item).toContainText(`127.0.0.1:${chat.port}/…TAIL`);
    await expect(item).toContainText("Card created, Card moved, Card assigned, New comment");
    expect(await page.content()).not.toContain(secretPath);

    await item.getByRole("button", { name: "Send test" }).click();
    await expect(toast(page)).toContainText("Test message posted (HTTP 200)");
    expect(chat.received).toHaveLength(1);
    expect(chat.received[0].path).toBe(secretPath);
    expect(chat.received[0].body.text).toMatch(/^Kanbun is connected\. Updates from the board Website relaunch will be posted here\.$/);
    await item.locator("summary", { hasText: "Recent deliveries" }).click();
    await expect(item.getByRole("table")).toContainText("Delivered (HTTP 200)");

    const violations = await axeViolations(page);
    expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);

    // A card added on the board is posted as Block Kit with a link to it.
    await page.goto(boardUrl);
    await addCard(page, "To do", title);
    await expect.poll(() => chat.received.find((r) => String(r.body.text).includes(title))).toBeTruthy();
    const posted = chat.received.find((r) => String(r.body.text).includes(title))!.body as {
      text: string;
      blocks: { text?: { text: string } }[];
    };
    expect(posted.text).toBe(`Ada Admin added a card: ${title}`);
    expect(posted.blocks[0].text!.text).toMatch(new RegExp(`<http://localhost:\\d+/tasks/[^/]+/cards/[^|]+\\|${title}>`));

    // Edit: switch to Mattermost and keep the URL by leaving it empty.
    await page.goto(`${boardUrl}/settings`);
    await item.getByRole("button", { name: "Edit" }).click();
    const edit = item.getByRole("form", { name: "Edit: #launch" });
    await expect(edit.getByLabel("Incoming webhook URL")).toHaveValue("");
    await expect(edit.getByText(`Leave empty to keep the current URL (127.0.0.1:${chat.port}/…TAIL).`)).toBeVisible();
    await edit.getByLabel("Chat service").selectOption({ label: "Mattermost" });
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(toast(page)).toContainText("Changes saved");
    await expect(item).toContainText("Mattermost");
    await item.getByRole("button", { name: "Send test" }).click();
    await expect(toast(page)).toContainText("Test message posted (HTTP 200)");
    const mattermost = chat.received.at(-1)!;
    expect(mattermost.path).toBe(secretPath);
    expect(mattermost.body).toMatchObject({ username: "Kanbun" });
    expect(Array.isArray(mattermost.body.attachments)).toBe(true);

    // Microsoft Teams: an Adaptive Card for a Workflows webhook.
    await item.getByRole("button", { name: "Edit" }).click();
    const teamsEdit = item.getByRole("form", { name: "Edit: #launch" });
    await teamsEdit.getByLabel("Chat service").selectOption({ label: "Microsoft Teams" });
    await expect(teamsEdit.getByLabel("Incoming webhook URL")).toHaveAttribute("placeholder", /powerautomate/);
    await teamsEdit.getByRole("button", { name: "Save" }).click();
    await expect(toast(page)).toContainText("Changes saved");
    await expect(item).toContainText("Microsoft Teams");
    await item.getByRole("button", { name: "Send test" }).click();
    await expect(toast(page)).toContainText("Test message posted (HTTP 200)");
    const teams = chat.received.at(-1)!.body as { type: string; attachments: { contentType: string; content: { type: string } }[] };
    expect(teams.type).toBe("message");
    expect(teams.attachments[0]).toMatchObject({ contentType: "application/vnd.microsoft.card.adaptive", content: { type: "AdaptiveCard" } });

    await item.getByRole("button", { name: "Turn off" }).click();
    await expect(item.getByText("Off", { exact: true })).toBeVisible();

    // The changes are in the audit log.
    await page.goto("/admin/audit");
    const table = page.getByRole("table", { name: "Audit log" });
    await expect(table.getByRole("row").filter({ hasText: "Chat notification added" }).first()).toContainText("#launch");
    await expect(table.getByRole("row").filter({ hasText: "Chat notification tested" }).first()).toBeVisible();
    await expect(table.getByRole("row").filter({ hasText: "Chat notification changed" }).first()).toBeVisible();

    await page.goto(`${boardUrl}/settings`);
    await item.getByRole("button", { name: "Delete" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect(toast(page)).toContainText("Chat notification deleted");
    await expect(section.getByText("No chat notifications yet.")).toBeVisible();
  } finally {
    // Leave the demo board as it was for the other specs.
    await openDemoBoard(page);
    if (await card(page, "To do", title).count()) {
      await card(page, "To do", title).getByRole("link").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Delete card" }).click();
      await expect(card(page, "To do", title)).toHaveCount(0);
    }
    await chat.close();
  }
});
