"use client";

import ActionForm from "@/components/ui/ActionForm";
import RelativeTime from "@/components/ui/RelativeTime";
import { buttonClass } from "@/components/ui/button";
import { formatDate, t, type Locale } from "@/lib/i18n";
import { disconnectAppAction } from "@/server/oauth-actions";

export interface ConnectedAppRow {
  id: string;
  name: string;
  /** The app's address (host of its metadata document), or null for a self-registered app. */
  host: string | null;
  scopes: string;
  createdAt: string;
  lastUsedAt: string | null;
}

// The "Connected apps" section of the settings page: assistants' apps the
// user allowed to use Kanbun over MCP with OAuth (docs/MCP.md), and a button
// to disconnect each.
export default function ConnectedAppsSettings({ locale, apps }: { locale: Locale; apps: ConnectedAppRow[] }) {
  return (
    <section aria-labelledby="connected-apps-title" className="bg-surface border border-line rounded-panel p-4 space-y-4">
      <div className="space-y-1">
        <h2 id="connected-apps-title" className="text-md font-semibold">
          {t("settingsConnectedApps", locale)}
        </h2>
        <p className="text-sm text-ink-muted">{t("settingsConnectedAppsHint", locale)}</p>
      </div>
      {apps.length === 0 ? (
        <p className="text-sm text-ink-muted">{t("connectedAppsNone", locale)}</p>
      ) : (
        <ul className="divide-y divide-line border-t border-line" aria-label={t("settingsConnectedApps", locale)}>
          {apps.map((app) => (
            <li key={app.id} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <div className="flex-1 min-w-[12rem]">
                <div className="font-medium break-words">
                  {app.name}{" "}
                  <span className="text-xs font-normal rounded-control border border-line px-1.5 py-0.5 text-ink-muted">
                    {app.scopes === "write" ? t("apiTokenScopeWrite", locale) : t("apiTokenScopeRead", locale)}
                  </span>
                </div>
                <div className="text-xs text-ink-muted space-x-2">
                  <span>{app.host ?? t("oauthAppRegistered", locale)}</span>
                  <span>
                    {t("connectedAppSince", locale)}: {formatDate(new Date(app.createdAt), locale)}
                  </span>
                  <span>
                    {t("apiTokenLastUsed", locale)}:{" "}
                    {app.lastUsedAt ? <RelativeTime iso={app.lastUsedAt} locale={locale} /> : t("apiTokenNeverUsed", locale)}
                  </span>
                </div>
              </div>
              <ActionForm
                action={disconnectAppAction}
                success={t("connectedAppDisconnectedToast", locale)}
                confirm={{
                  title: t("connectedAppDisconnectConfirm", locale).replace("{app}", app.name),
                  body: t("connectedAppDisconnectBody", locale),
                  confirmLabel: t("connectedAppDisconnect", locale),
                  danger: true,
                }}
              >
                <input type="hidden" name="grantId" value={app.id} />
                <button
                  className={buttonClass("ghost", "sm", "text-danger hover:text-danger")}
                  aria-label={`${t("connectedAppDisconnect", locale)}: ${app.name}`}
                >
                  {t("connectedAppDisconnect", locale)}
                </button>
              </ActionForm>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
