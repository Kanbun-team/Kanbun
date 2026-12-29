import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  authorizationRedirect,
  bearerChallenge,
  isAllowedRedirectUri,
  isMetadataClientId,
  parseOAuthBearer,
  pkceMatches,
  readClientMetadata,
  redirectHost,
  redirectUriMatches,
  requestedScope,
  resourceMatches,
  serverMetadata,
} from "@/lib/oauth";

describe("oauth helpers", () => {
  it("checks PKCE S256", () => {
    const verifier = "a".repeat(43) + "-._~";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    expect(pkceMatches(verifier, challenge)).toBe(true);
    expect(pkceMatches(verifier + "x", challenge)).toBe(false);
    expect(pkceMatches("short", createHash("sha256").update("short").digest("base64url"))).toBe(false);
  });

  it("reads the scope a request asks for", () => {
    expect(requestedScope("read write")).toBe("write");
    expect(requestedScope("read")).toBe("read");
    expect(requestedScope("offline_access")).toBe("write");
    expect(requestedScope(undefined, "read")).toBe("read");
  });

  it("accepts https, loopback http and app schemes as redirect URIs", () => {
    expect(isAllowedRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(isAllowedRedirectUri("http://127.0.0.1:33418/callback")).toBe(true);
    expect(isAllowedRedirectUri("http://localhost/callback")).toBe(true);
    expect(isAllowedRedirectUri("cursor://anysphere.cursor-mcp/oauth/callback")).toBe(true);
    expect(isAllowedRedirectUri("http://evil.example/callback")).toBe(false);
    expect(isAllowedRedirectUri("javascript:alert(1)")).toBe(false);
    expect(isAllowedRedirectUri("https://a.example/cb#frag")).toBe(false);
    expect(isAllowedRedirectUri("https://user:pw@a.example/cb")).toBe(false);
  });

  it("matches redirect URIs exactly, loopback with any port", () => {
    const registered = ["https://claude.ai/api/mcp/auth_callback", "http://127.0.0.1/callback"];
    expect(redirectUriMatches("https://claude.ai/api/mcp/auth_callback", registered)).toBe(true);
    expect(redirectUriMatches("https://claude.ai/api/mcp/auth_callback/", registered)).toBe(false);
    expect(redirectUriMatches("http://127.0.0.1:5173/callback", registered)).toBe(true);
    expect(redirectUriMatches("http://127.0.0.1:5173/other", registered)).toBe(false);
    expect(redirectUriMatches("http://localhost:5173/callback", registered)).toBe(false);
  });

  it("knows a metadata document client id", () => {
    expect(isMetadataClientId("https://app.example/oauth/client.json")).toBe(true);
    expect(isMetadataClientId("https://app.example/")).toBe(false);
    expect(isMetadataClientId("http://app.example/client.json")).toBe(false);
    expect(isMetadataClientId("kbo_123")).toBe(false);
  });

  it("checks a client metadata document", () => {
    const url = "https://app.example/client.json";
    const good = { client_id: url, client_name: "App", redirect_uris: ["https://app.example/cb"], token_endpoint_auth_method: "none" };
    expect(readClientMetadata(good, url)).toEqual({
      ok: true,
      value: { name: "App", redirectUris: ["https://app.example/cb"], clientUri: null },
    });
    expect(readClientMetadata({ ...good, client_id: "https://other.example/c.json" }, url).ok).toBe(false);
    expect(readClientMetadata({ ...good, redirect_uris: [] }, url).ok).toBe(false);
    expect(readClientMetadata({ ...good, redirect_uris: ["http://evil.example/cb"] }, url).ok).toBe(false);
    expect(readClientMetadata({ ...good, token_endpoint_auth_method: "client_secret_basic" }, url).ok).toBe(false);
    const unnamed = readClientMetadata({ ...good, client_name: "\u0007" }, url);
    expect(unnamed.ok && unnamed.value.name).toBe("app.example");
  });

  it("checks the resource parameter", () => {
    const canonical = "https://kanbun.test/api/mcp";
    expect(resourceMatches(undefined, canonical)).toBe(true);
    expect(resourceMatches("https://kanbun.test/api/mcp/", canonical)).toBe(true);
    expect(resourceMatches("https://other.test/api/mcp", canonical)).toBe(false);
  });

  it("builds the redirect back with iss", () => {
    const url = new URL(authorizationRedirect("https://app.example/cb?x=1", { code: "c", state: "s", error: null }, "https://kanbun.test"));
    expect(Object.fromEntries(url.searchParams)).toEqual({ x: "1", code: "c", state: "s", iss: "https://kanbun.test" });
  });

  it("parses only OAuth access tokens", () => {
    const token = "kba_" + "0".repeat(64);
    expect(parseOAuthBearer(`Bearer ${token}`)).toBe(token);
    expect(parseOAuthBearer("Bearer kbn_" + "0".repeat(64))).toBeNull();
  });

  it("describes the server and the challenge", () => {
    const meta = serverMetadata("https://kanbun.test");
    expect(meta.code_challenge_methods_supported).toEqual(["S256"]);
    expect(meta.client_id_metadata_document_supported).toBe(true);
    expect(meta.token_endpoint_auth_methods_supported).toEqual(["none"]);
    expect(bearerChallenge("https://kanbun.test", { error: "invalid_token" })).toBe(
      'Bearer resource_metadata="https://kanbun.test/.well-known/oauth-protected-resource/api/mcp", scope="read write", error="invalid_token"'
    );
    expect(redirectHost("http://127.0.0.1:8080/cb")).toBe("127.0.0.1:8080");
  });
});
