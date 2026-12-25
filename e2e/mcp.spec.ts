import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { card, loginAs, openDemoBoard } from "./helpers";

// The MCP endpoint for assistants (docs/MCP.md). The e2e server runs with
// MCP_ENABLED=1. Tokens are made in settings like a person would; the
// requests are what an MCP client sends.

async function createToken(page: Page, name: string, scope: "Read only" | "Read and write"): Promise<string> {
  const section = page.getByRole("region", { name: "API tokens" });
  await section.getByLabel("Token name").fill(name);
  await section.getByLabel("Access").selectOption({ label: scope });
  await section.getByRole("button", { name: "Create token" }).click();
  const token = await section.getByLabel("Your new token").inputValue();
  await section.getByRole("button", { name: "Done" }).click();
  return token;
}

let nextId = 0;
async function rpc(request: APIRequestContext, token: string, method: string, params: Record<string, unknown> = {}) {
  const res = await request.post("/api/mcp", {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-11-25",
    },
    data: { jsonrpc: "2.0", id: ++nextId, method, params },
  });
  expect(res.status()).toBe(200);
  return (await res.json()) as { result?: Record<string, any>; error?: { code: number; message: string } }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

test("an assistant finds, creates, moves and comments on a card with a token", async ({ page, request }) => {
  await loginAs(page, "admin");
  await page.goto("/settings");
  const section = page.getByRole("region", { name: "API tokens" });
  await expect(section.getByText(/Assistants that speak MCP/)).toBeVisible();
  await expect(section.locator("code", { hasText: /\/api\/mcp$/ })).toBeVisible();

  const stamp = Date.now();
  const writeToken = await createToken(page, `Assistant ${stamp}`, "Read and write");
  const readToken = await createToken(page, `Assistant reader ${stamp}`, "Read only");

  // Without a token: 401, like the REST API.
  expect((await request.post("/api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "ping" } })).status()).toBe(401);

  const init = await rpc(request, writeToken, "initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "e2e", version: "1" },
  });
  expect(init.result).toMatchObject({ protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "kanbun" } });

  const readTools = (await rpc(request, readToken, "tools/list")).result!.tools.map((t: { name: string }) => t.name);
  expect(readTools).not.toContain("create_card");

  const boards = (await rpc(request, readToken, "tools/call", { name: "list_boards", arguments: { limit: 100 } })).result!;
  const board = boards.structuredContent.boards.find((b: { name: string }) => b.name === "Website relaunch");
  const detail = (await rpc(request, readToken, "tools/call", { name: "get_board", arguments: { boardId: board.id } })).result!
    .structuredContent;
  const todo = detail.columns.find((c: { name: string }) => c.name === "To do");
  const review = detail.columns.find((c: { name: string }) => c.name === "Review");

  const title = `From the assistant ${stamp}`;
  const created = (
    await rpc(request, writeToken, "tools/call", { name: "create_card", arguments: { boardId: board.id, columnId: todo.id, title } })
  ).result!;
  expect(created.isError).toBe(false);
  const cardId = created.structuredContent.id as string;
  try {
    await openDemoBoard(page);
    await expect(card(page, "To do", title)).toBeVisible();

    const moved = await rpc(request, writeToken, "tools/call", { name: "move_card", arguments: { cardId, columnId: review.id } });
    expect(moved.result?.isError).toBe(false);
    const comment = await rpc(request, writeToken, "tools/call", {
      name: "add_comment",
      arguments: { cardId, body: "Moved to review by the assistant." },
    });
    expect(comment.result?.isError).toBe(false);

    await page.reload();
    await expect(card(page, "Review", title)).toBeVisible();
    await card(page, "Review", title).getByRole("link").first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Moved to review by the assistant.")).toBeVisible();

    // The read-only token is refused the write tool.
    const refused = await rpc(request, readToken, "tools/call", { name: "add_comment", arguments: { cardId, body: "Nope" } });
    expect(refused.error?.message).toMatch(/write scope/);
  } finally {
    await request.delete(`/api/v1/cards/${cardId}`, { headers: { Authorization: `Bearer ${writeToken}` } });
  }
});
