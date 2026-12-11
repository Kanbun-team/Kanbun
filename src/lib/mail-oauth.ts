// OAuth2 sign-in for IMAP mailboxes (Gmail and Microsoft 365): which
// providers the instance has set up, and their IMAP servers. Also imported by
// the settings form, so nothing here needs Node; the authorization URL and
// the token requests are in src/server/mail-oauth.ts. See
// docs/EMAIL_TO_CARD.md.
//
// The IMAP server of a provider is fixed here, never taken from what a user
// typed: an access token must only ever be sent to the provider's own server.

export const MAIL_OAUTH_PROVIDERS = ["google", "microsoft"] as const;
export type MailOauthProvider = (typeof MAIL_OAUTH_PROVIDERS)[number];

/** `BoardMailbox.authType`: a password, or the provider that issued the token. */
export type MailboxAuthType = "password" | MailOauthProvider;

export const MAIL_OAUTH_CALLBACK_PATH = "/api/mail-oauth/callback";

/** Product names, the same in every language. */
export const MAIL_OAUTH_LABEL: Record<MailOauthProvider, string> = {
  google: "Google",
  microsoft: "Microsoft 365",
};

export const MAIL_OAUTH_IMAP: Record<MailOauthProvider, { host: string; port: number; security: "tls" }> = {
  google: { host: "imap.gmail.com", port: 993, security: "tls" },
  microsoft: { host: "outlook.office365.com", port: 993, security: "tls" },
};

export interface MailOauthConfig {
  provider: MailOauthProvider;
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
}

export function isMailOauthProvider(value: string): value is MailOauthProvider {
  return (MAIL_OAUTH_PROVIDERS as readonly string[]).includes(value);
}

// A directory (tenant) id, a domain, or "common" / "organizations" / "consumers".
const TENANT_RE = /^[a-z0-9][a-z0-9.-]*$/i;

/** The provider's configuration, or null when the instance has not set it up. */
export function mailOauthConfig(
  provider: MailOauthProvider,
  env: Record<string, string | undefined> = process.env
): MailOauthConfig | null {
  const prefix = provider === "google" ? "IMAP_GOOGLE" : "IMAP_MICROSOFT";
  const clientId = env[`${prefix}_CLIENT_ID`]?.trim();
  const clientSecret = env[`${prefix}_CLIENT_SECRET`]?.trim();
  if (!clientId || !clientSecret) return null;
  if (provider === "google") {
    return {
      provider,
      clientId,
      clientSecret,
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      scope: "https://mail.google.com/",
    };
  }
  const tenant = env.IMAP_MICROSOFT_TENANT?.trim() || "common";
  if (!TENANT_RE.test(tenant)) return null;
  const base = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`;
  return {
    provider,
    clientId,
    clientSecret,
    authorizeUrl: `${base}/authorize`,
    tokenUrl: `${base}/token`,
    scope: "https://outlook.office.com/IMAP.AccessAsUser.All offline_access",
  };
}

/** The providers a board owner can pick from. */
export function mailOauthProviders(env: Record<string, string | undefined> = process.env): MailOauthProvider[] {
  return MAIL_OAUTH_PROVIDERS.filter((p) => mailOauthConfig(p, env) !== null);
}
