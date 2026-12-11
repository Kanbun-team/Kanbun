// The end of a mailbox sign-in at Google or Microsoft 365: checks that the
// callback belongs to the sign-in this user started, trades the code for
// tokens and saves the mailbox. Called by the callback route
// (src/app/api/mail-oauth/callback/route.ts).

import { prisma } from "@/lib/db-local";
import { MAIL_OAUTH_CALLBACK_PATH, MAIL_OAUTH_IMAP, mailOauthConfig } from "@/lib/mail-oauth";
import { audit } from "@/server/audit";
import { canManageBoard, resolveBoardAccess } from "@/server/board-access";
import { appBaseUrl } from "@/server/email";
import {
  MailOauthError,
  encryptMailboxToken,
  exchangeMailCode,
  forgetMailToken,
  openPendingMailOauth,
  type PendingMailOauth,
} from "@/server/mail-oauth";

/** The address to register at the provider. */
export function mailOauthRedirectUri(): string {
  return appBaseUrl() + MAIL_OAUTH_CALLBACK_PATH;
}

export function mailOauthCookieOptions() {
  return {
    httpOnly: true,
    // Lax: the cookie has to come along when the provider sends the browser back.
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production" && appBaseUrl().startsWith("https:"),
    path: "/api/mail-oauth",
    // Longer than the sign-in may take, so a late return can still say so.
    maxAge: 60 * 60,
  };
}

/** What the settings page says after the browser comes back. */
export const MAIL_OAUTH_RESULTS = ["connected", "cancelled", "expired", "scope", "client", "failed"] as const;
export type MailOauthResult = (typeof MAIL_OAUTH_RESULTS)[number];

export interface MailOauthOutcome {
  /** Null when there is no way to tell which board the sign-in was for. */
  boardId: string | null;
  result: MailOauthResult;
}

export async function completeMailOauth(
  input: {
    sealed: string | undefined;
    state: string | null;
    code: string | null;
    error: string | null;
    user: { id: string; username: string; role: string };
  },
  opts: { fetch?: typeof fetch; now?: number } = {}
): Promise<MailOauthOutcome> {
  // Opened without the time limit first, to know which board to go back to.
  const started = openPendingMailOauth(input.sealed, 0);
  if (!started || started.userId !== input.user.id) return { boardId: null, result: "expired" };
  const done = (result: MailOauthResult): MailOauthOutcome => ({ boardId: started.boardId, result });
  const pending = openPendingMailOauth(input.sealed, opts.now);
  if (!pending || !input.state || pending.state !== input.state) return done("expired");

  // Rights may have changed while the sign-in was open.
  const access = await resolveBoardAccess(input.user, pending.boardId, "view").catch(() => null);
  if (!access || !canManageBoard(access)) return { boardId: null, result: "failed" };

  if (input.error) return done(input.error === "access_denied" ? "cancelled" : "failed");
  const config = mailOauthConfig(pending.provider);
  const column = await prisma.boardColumn.findUnique({ where: { id: pending.columnId }, select: { boardId: true, name: true } });
  if (!input.code || !config || column?.boardId !== pending.boardId) return done("failed");

  let refreshToken: string;
  try {
    const tokens = await exchangeMailCode(
      config,
      { code: input.code, verifier: pending.verifier, redirectUri: mailOauthRedirectUri() },
      opts.fetch
    );
    // Google lets people untick access on its consent screen.
    if (pending.provider === "google" && tokens.scope !== null && !tokens.scope.split(" ").includes(config.scope)) {
      return done("scope");
    }
    if (!tokens.refreshToken) return done("failed");
    refreshToken = tokens.refreshToken;
  } catch (err) {
    if (!(err instanceof MailOauthError)) throw err;
    console.warn(`[email-to-card] sign-in with ${pending.provider} failed: ${err.message}`);
    return done(err.kind === "client" ? "client" : "failed");
  }

  await saveSignedInMailbox(pending, refreshToken, column.name, input.user);
  return done("connected");
}

/** A new mailbox starts switched off, as with a password. */
async function saveSignedInMailbox(
  pending: PendingMailOauth,
  refreshToken: string,
  columnName: string,
  user: { id: string; username: string }
): Promise<void> {
  const { boardId, provider, username, folder, columnId } = pending;
  const fields = {
    ...MAIL_OAUTH_IMAP[provider],
    authType: provider,
    username,
    folder,
    columnId,
    passwordEnc: "",
    oauthTokenEnc: encryptMailboxToken(refreshToken),
  };
  const existing = await prisma.boardMailbox.findUnique({ where: { boardId }, select: { id: true } });
  const saved = existing
    ? await prisma.boardMailbox.update({
        where: { id: existing.id },
        data: { ...fields, failureCount: 0, lastError: null },
        select: { id: true },
      })
    : await prisma.boardMailbox.create({
        data: { boardId, ...fields, enabled: false, createdById: user.id },
        select: { id: true },
      });
  forgetMailToken(saved.id);
  await audit({
    action: existing ? "emailToCard.update" : "emailToCard.create",
    actor: { id: user.id, name: user.username },
    target: { type: "mailbox", id: saved.id, name: `${username}@${fields.host}` },
    details: { boardId, signIn: provider, username, folder, column: columnName },
  });
}
