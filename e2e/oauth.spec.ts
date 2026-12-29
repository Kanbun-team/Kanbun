import { createHash, randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PASSWORD, axeViolations } from "./helpers";

// OAuth sign-in for the MCP endpoint (docs/MCP.md), the way an assistant's
// app does it: discovery, registration, the consent screen (after signing
// in), the code, tokens, an MCP call, and disconnecting in settings.

test("an app connects over OAuth after the user allows it, and is disconnected in settings", async ({ page, request }) => {
  const challenge401 = await request.post("/api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "ping" } });
  expect(challenge401.status()).toBe(401);
  const prmUrl = /resource_metadata="([^"]+)"/.exec(challenge401.headers()["www-authenticate"] ?? "")?.[1];
  expect(prmUrl).toMatch(/\/\.well-known\/oauth-protected-resource\/api\/mcp$/);

  // The metadata names the issuer by its public URL; ask this server directly.
  const prm = await (await request.get("/.well-known/oauth-protected-resource/api/mcp")).json();
  const server = await (await request.get("/.well-known/oauth-authorization-server")).json();
  expect(prm.authorization_servers).toEqual([server.issuer]);
  expect(server.code_challenge_methods_supported).toEqual(["S256"]);

  const redirectUri = "http://127.0.0.1:9/callback";
  const name = `E2E assistant ${Date.now()}`;
  const reg = await request.post("/api/oauth/register", {
    data: { client_name: name, redirect_uris: [redirectUri], token_endpoint_auth_method: "none" },
  });
  expect(reg.status()).toBe(201);
  const clientId = (await reg.json()).client_id as string;

  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz",
    scope: "read write",
    resource: prm.resource,
  });

  // The app on the user's computer receives the redirect.
  let landed: URL | null = null;
  await page.route("http://127.0.0.1:9/**", async (route) => {
    landed = new URL(route.request().url());
    await route.fulfill({ status: 200, contentType: "text/plain", body: "You can close this window." });
  });

  // Signed out, the consent screen goes through the login page and back.
  await page.goto(`/oauth/authorize?${query}`);
  await expect(page).toHaveURL(/\/login\?from=/);
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: `Allow ${name} to use Kanbun?` })).toBeVisible();
  await expect(page.getByText("Registered itself, not verified")).toBeVisible();
  await expect(page.getByText("127.0.0.1:9")).toBeVisible();
  await expect(page.getByRole("note")).toContainText("runs on a computer");
  await expect(page.getByRole("radio", { name: /Read and write/ })).toBeChecked();
  expect(await axeViolations(page)).toEqual([]);

  await page.getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => landed?.searchParams.get("code") ?? null).toMatch(/^kbc_/);
  expect(landed!.searchParams.get("state")).toBe("xyz");
  expect(landed!.searchParams.get("iss")).toBe(server.issuer);

  const tokenRes = await request.post("/api/oauth/token", {
    form: {
      grant_type: "authorization_code",
      code: landed!.searchParams.get("code")!,
      client_id: clientId,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource: prm.resource,
    },
  });
  expect(tokenRes.status()).toBe(200);
  const tokens = await tokenRes.json();
  expect(tokens.scope).toBe("read write");

  const call = (accessToken: string) =>
    request.post("/api/mcp", {
      headers: { Authorization: `Bearer ${accessToken}`, "MCP-Protocol-Version": "2025-11-25" },
      data: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_boards", arguments: {} } },
    });
  const listed = await call(tokens.access_token);
  expect(listed.status()).toBe(200);
  expect(JSON.stringify(await listed.json())).toContain("Website relaunch");

  // Settings lists the app; disconnecting it ends its access.
  await page.unroute("http://127.0.0.1:9/**");
  await page.goto("/settings");
  const section = page.getByRole("region", { name: "Connected apps" });
  const row = section.getByRole("listitem").filter({ hasText: name });
  await expect(row).toContainText("Read and write");
  await row.getByRole("button", { name: `Disconnect: ${name}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Disconnect" }).click();
  await expect(row).toHaveCount(0);
  expect((await call(tokens.access_token)).status()).toBe(401);
});
