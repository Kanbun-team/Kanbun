import { describe, expect, it } from "vitest";
import { mailOauthConfig, mailOauthProviders } from "@/lib/mail-oauth";
import { mailOauthAuthorizeUrl, pkceChallenge } from "@/server/mail-oauth";

const google = { IMAP_GOOGLE_CLIENT_ID: "g", IMAP_GOOGLE_CLIENT_SECRET: "gs" };
const microsoft = { IMAP_MICROSOFT_CLIENT_ID: "m", IMAP_MICROSOFT_CLIENT_SECRET: "ms" };

describe("mail OAuth2 providers", () => {
  it("offers only providers with both a client id and a secret", () => {
    expect(mailOauthProviders({})).toEqual([]);
    expect(mailOauthProviders({ IMAP_GOOGLE_CLIENT_ID: "g" })).toEqual([]);
    expect(mailOauthProviders(google)).toEqual(["google"]);
    expect(mailOauthProviders({ ...google, ...microsoft })).toEqual(["google", "microsoft"]);
  });

  it("uses the Microsoft tenant, and refuses one that would change the address", () => {
    expect(mailOauthConfig("microsoft", microsoft)?.tokenUrl).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/token");
    expect(mailOauthConfig("microsoft", { ...microsoft, IMAP_MICROSOFT_TENANT: "contoso.com" })?.authorizeUrl).toBe(
      "https://login.microsoftonline.com/contoso.com/oauth2/v2.0/authorize"
    );
    expect(mailOauthConfig("microsoft", { ...microsoft, IMAP_MICROSOFT_TENANT: "../evil" })).toBeNull();
  });

  it("asks Microsoft for IMAP access and a refresh token, without an address hint", () => {
    const url = new URL(
      mailOauthAuthorizeUrl(mailOauthConfig("microsoft", microsoft)!, {
        redirectUri: "https://k.example.com/api/mail-oauth/callback",
        state: "s",
        verifier: "v",
        address: "support@contoso.com",
      })
    );
    expect(url.searchParams.get("scope")).toBe("https://outlook.office.com/IMAP.AccessAsUser.All offline_access");
    expect(url.searchParams.get("prompt")).toBe("select_account");
    expect(url.searchParams.get("login_hint")).toBeNull();
    expect(url.searchParams.get("code_challenge")).toBe(pkceChallenge("v"));
  });

  it("computes the S256 challenge", () => {
    // base64url(sha256("abc")), without padding.
    expect(pkceChallenge("abc")).toBe("ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");
  });
});
