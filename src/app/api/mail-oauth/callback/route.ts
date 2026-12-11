import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/auth";
import { appBaseUrl } from "@/server/email";
import { MAIL_OAUTH_COOKIE } from "@/server/mail-oauth";
import { completeMailOauth, mailOauthCookieOptions } from "@/server/mail-oauth-connect";

// Where Google or Microsoft send the browser back after a mailbox sign-in
// (docs/EMAIL_TO_CARD.md). Everything is checked against the encrypted cookie
// of the sign-in this user started.
export async function GET(req: NextRequest) {
  const user = (await auth())?.user;
  const params = req.nextUrl.searchParams;
  let path = "/login";
  if (user?.id) {
    const { boardId, result } = await completeMailOauth({
      sealed: req.cookies.get(MAIL_OAUTH_COOKIE)?.value,
      state: params.get("state"),
      code: params.get("code"),
      error: params.get("error"),
      user: { id: user.id, username: user.username, role: user.role },
    });
    path = boardId ? `/tasks/${boardId}/settings?mailbox=${result}#email-to-card` : "/";
  }
  const res = NextResponse.redirect(new URL(path, appBaseUrl()));
  res.cookies.set(MAIL_OAUTH_COOKIE, "", { ...mailOauthCookieOptions(), maxAge: 0 });
  return res;
}
