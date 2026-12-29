import { notFound, redirect } from "next/navigation";
import { safeAuth } from "@/auth";
import Logo from "@/components/Logo";
import { buttonClass } from "@/components/ui/button";
import { getLocale } from "@/lib/get-locale";
import { t } from "@/lib/i18n";
import { mcpEnabled } from "@/lib/mcp";
import { isLoopbackRedirect, redirectHost } from "@/lib/oauth";
import { checkAuthorizeRequest, firstParams } from "@/server/oauth-authorize";
import { answerAuthorizationAction } from "@/server/oauth-actions";
import { titleMetadata } from "@/server/page-title";

// The OAuth consent screen (docs/MCP.md): an assistant's app asks to use
// Kanbun as the signed-in user through the MCP endpoint. The user sees which
// app, where it sends them back, and picks read or read and write.

export function generateMetadata() {
  return titleMetadata("oauthPageTitle");
}

export default async function AuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!mcpEnabled()) notFound();
  const raw = await searchParams;
  const session = await safeAuth();
  if (session.status !== "ok") {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(raw)) if (typeof v === "string") query.set(k, v);
    redirect(`/login?from=${encodeURIComponent(`/oauth/authorize?${query}`)}`);
  }
  const user = session.session.user;
  const locale = await getLocale();
  const params = firstParams(raw);
  const check = await checkAuthorizeRequest(params);
  if (check.kind === "redirect") redirect(check.url);

  const shell = (children: React.ReactNode) => (
    <main className="min-h-screen flex items-center justify-center px-4 py-10 safe-top safe-bottom bg-paper">
      <div className="w-full max-w-md">
        <div className="flex flex-col items-center mb-6">
          <Logo size={48} />
        </div>
        <div className="bg-surface border border-line rounded-panel p-6 shadow-float space-y-4">{children}</div>
      </div>
    </main>
  );

  if (check.kind === "page") {
    return shell(
      <>
        <h1 className="text-lg font-semibold">{t("oauthErrorTitle", locale)}</h1>
        <p className="text-sm text-ink-muted">{t("oauthErrorBody", locale)}</p>
        <p className="text-sm font-mono break-words">{check.reason}</p>
      </>
    );
  }

  const { client, redirectUri, scope } = check;
  const host = redirectHost(redirectUri);
  const local = isLoopbackRedirect(redirectUri);
  const appHost = client.kind === "metadata" ? new URL(client.clientId).host : null;
  const name = user.displayName || user.username;

  return shell(
    <form action={answerAuthorizationAction} className="space-y-4">
      {Object.entries(params)
        .filter(([k]) => k !== "redirect_uri")
        .map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
      <input type="hidden" name="redirect_uri" value={redirectUri} />
      <h1 className="text-lg font-semibold break-words">{t("oauthTitle", locale).replace("{app}", client.name)}</h1>
      <p className="text-sm">{t("oauthIntro", locale).replace("{app}", client.name)}</p>
      <dl className="text-sm grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-ink-muted">{t("oauthSignedInAs", locale)}</dt>
        <dd className="break-words">{name}</dd>
        <dt className="text-ink-muted">{t("oauthAppAddress", locale)}</dt>
        <dd className="break-words">{appHost ?? t("oauthAppRegistered", locale)}</dd>
        <dt className="text-ink-muted">{t("oauthReturnsTo", locale)}</dt>
        <dd className="break-words font-mono">{host}</dd>
      </dl>
      {local && (
        <p role="note" className="text-sm rounded-control border border-warning/40 bg-warning/10 px-3 py-2">
          {t("oauthLocalWarning", locale)}
        </p>
      )}
      <fieldset className="space-y-2">
        <legend className="text-sm text-ink-muted mb-1">{t("apiTokenScope", locale)}</legend>
        <label className="flex items-start gap-2 text-sm">
          <input type="radio" name="access" value="read" defaultChecked={scope === "read"} className="mt-1 shrink-0" />
          <span>
            <span className="font-medium">{t("apiTokenScopeRead", locale)}</span>
            <span className="block text-ink-muted">{t("oauthAccessReadHint", locale)}</span>
          </span>
        </label>
        {scope === "write" && (
          <label className="flex items-start gap-2 text-sm">
            <input type="radio" name="access" value="write" defaultChecked className="mt-1 shrink-0" />
            <span>
              <span className="font-medium">{t("apiTokenScopeWrite", locale)}</span>
              <span className="block text-ink-muted">{t("oauthAccessWriteHint", locale)}</span>
            </span>
          </label>
        )}
      </fieldset>
      <p className="text-xs text-ink-muted">{t("oauthDisconnectHint", locale)}</p>
      <div className="flex flex-wrap gap-2 justify-end">
        <button name="decision" value="deny" className={buttonClass("secondary")}>
          {t("oauthDeny", locale)}
        </button>
        <button name="decision" value="allow" className={buttonClass("primary")}>
          {t("oauthAllow", locale)}
        </button>
      </div>
    </form>
  );
}
