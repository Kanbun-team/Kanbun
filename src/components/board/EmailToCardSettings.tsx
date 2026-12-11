"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import ActionForm from "@/components/ui/ActionForm";
import RelativeTime from "@/components/ui/RelativeTime";
import { useUi } from "@/components/ui/UiProvider";
import { buttonClass } from "@/components/ui/button";
import { t, tn, type DictKey, type Locale } from "@/lib/i18n";
import { MAIL_OAUTH_LABEL, type MailOauthProvider, type MailboxAuthType } from "@/lib/mail-oauth";
import type { MailOauthResult } from "@/server/mail-oauth-connect";
import {
  deleteMailboxAction,
  saveMailboxAction,
  saveOauthMailboxAction,
  setMailboxEnabledAction,
  startMailboxOauthAction,
  testMailboxAction,
} from "@/server/email-to-card-actions";

const SIGN_IN_MESSAGE: Record<MailOauthResult, DictKey> = {
  connected: "emailOauthConnected",
  cancelled: "emailOauthCancelled",
  expired: "emailOauthExpired",
  scope: "emailOauthScope",
  client: "emailOauthClient",
  failed: "emailOauthFailed",
};

/** What the settings page sends: never the password or token, only how it signs in. */
export interface MailboxRow {
  host: string;
  port: number;
  security: "tls" | "starttls";
  username: string;
  authType: MailboxAuthType;
  folder: string;
  columnId: string | null;
  enabled: boolean;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  failureCount: number;
}

// Board settings: email to card. One IMAP mailbox per board; every unread
// message becomes a card in the chosen column (src/server/email-to-card.ts).
// Where the instance has OAuth2 set up, Gmail and Microsoft 365 mailboxes
// sign in at the provider instead of with a password.
export default function EmailToCardSettings({
  boardId,
  mailbox,
  columns,
  failureLimit,
  defaultPorts,
  providers,
  signInResult,
  locale,
}: {
  boardId: string;
  mailbox: MailboxRow | null;
  columns: { id: string; name: string }[];
  failureLimit: number;
  defaultPorts: { tls: number; starttls: number };
  /** The OAuth2 providers the instance has set up. */
  providers: MailOauthProvider[];
  /** How the sign-in the browser just came back from ended. */
  signInResult: MailOauthResult | null;
  locale: Locale;
}) {
  const ui = useUi();
  const router = useRouter();
  const id = useId();
  const [pending, startTransition] = useTransition();
  const [security, setSecurity] = useState<"tls" | "starttls">(mailbox?.security ?? "tls");
  const [port, setPort] = useState(String(mailbox?.port ?? defaultPorts.tls));
  const passwordRef = useRef<HTMLInputElement>(null);
  const label = "text-sm text-ink-muted";
  const [method, setMethod] = useState<MailboxAuthType>(() => providers.find((p) => p === mailbox?.authType) ?? "password");
  const provider = method === "password" ? null : method;
  const providerName = provider ? MAIL_OAUTH_LABEL[provider] : "";
  const hasPassword = mailbox?.authType === "password";
  const [address, setAddress] = useState(mailbox?.username ?? "");
  /** The stored sign-in is for this provider and address: no need to sign in to change the rest. */
  const signedIn = provider !== null && mailbox?.authType === provider && address.trim() === mailbox.username;

  // Shown once: the result stays on screen but leaves the address bar.
  const [result] = useState(signInResult);
  useEffect(() => {
    if (signInResult) window.history.replaceState(null, "", window.location.pathname + window.location.hash);
  }, [signInResult]);

  function signIn(fd: FormData) {
    if (!provider) return;
    fd.set("provider", provider);
    startTransition(async () => {
      const started = ui.report(await startMailboxOauthAction(fd));
      if (started.ok) window.location.assign(started.data.url);
    });
  }

  function save(fd: FormData) {
    startTransition(async () => {
      const action = provider ? saveOauthMailboxAction : saveMailboxAction;
      if (!ui.report(await action(fd)).ok) return;
      // The password is write-only: it does not stay in the form either.
      if (passwordRef.current) passwordRef.current.value = "";
      ui.toast({ message: t("savedToast", locale) });
      router.refresh();
    });
  }

  function test() {
    const fd = new FormData();
    fd.set("boardId", boardId);
    startTransition(async () => {
      const result = ui.report(await testMailboxAction(fd));
      if (!result.ok) return;
      ui.toast(
        result.data.ok
          ? { message: tn("emailTestOk", result.data.unseen, locale) }
          : { message: t("emailTestFailed", locale).replace("{error}", result.data.error), tone: "error" }
      );
    });
  }

  function changeSecurity(value: "tls" | "starttls") {
    // Follow the usual port unless one was typed.
    if (port === String(defaultPorts[security])) setPort(String(defaultPorts[value]));
    setSecurity(value);
  }

  return (
    <section aria-labelledby="email-title" id="email-to-card" className="bg-surface border border-line rounded-panel p-4 space-y-4 scroll-mt-20">
      <div className="space-y-1">
        <h2 id="email-title" className="text-md font-semibold">
          {t("emailTitle", locale)}
        </h2>
        <p className="text-sm text-ink-muted max-w-prose">{t("emailHint", locale)}</p>
      </div>

      {result && (
        <p role="status" className={`text-sm ${result === "connected" ? "text-ink" : "text-danger"}`}>
          {t(SIGN_IN_MESSAGE[result], locale)}
        </p>
      )}

      {mailbox && (
        <div className="rounded-control border border-line p-3 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <code className="font-mono text-sm break-all flex-1 min-w-0">
              {mailbox.authType === "password"
                ? `${mailbox.username} @ ${mailbox.host}:${mailbox.port} / ${mailbox.folder}`
                : `${mailbox.username} (${MAIL_OAUTH_LABEL[mailbox.authType]}) / ${mailbox.folder}`}
            </code>
            <span className={`text-xs rounded-control border border-line px-1.5 py-0.5 ${mailbox.enabled ? "text-ink" : "text-ink-muted"}`}>
              {mailbox.enabled ? t("emailOn", locale) : t("emailOff", locale)}
            </span>
          </div>
          <dl className="text-xs text-ink-muted grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt>{t("emailLastChecked", locale)}</dt>
            <dd>{mailbox.lastCheckedAt ? <RelativeTime iso={mailbox.lastCheckedAt} locale={locale} /> : t("emailNever", locale)}</dd>
            <dt>{t("emailLastSuccess", locale)}</dt>
            <dd>{mailbox.lastSuccessAt ? <RelativeTime iso={mailbox.lastSuccessAt} locale={locale} /> : t("emailNever", locale)}</dd>
          </dl>
          {mailbox.lastError && (
            <p className="text-xs text-danger break-words" role="status">
              {t("emailLastError", locale)}: {mailbox.lastError}
            </p>
          )}
          {mailbox.failureCount > 0 && (
            <p className="text-xs text-danger">
              {tn("emailFailing", mailbox.failureCount, locale).replace("{limit}", String(failureLimit))}
            </p>
          )}
          {!mailbox.columnId && <p className="text-xs text-danger">{t("emailNoColumn", locale)}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={pending} onClick={test} className={buttonClass("secondary", "sm")}>
              {t("emailTest", locale)}
            </button>
            <ActionForm action={setMailboxEnabledAction} success={t("savedToast", locale)}>
              <input type="hidden" name="boardId" value={boardId} />
              <input type="hidden" name="enabled" value={String(!mailbox.enabled)} />
              <button className={buttonClass("secondary", "sm")} disabled={!mailbox.enabled && !mailbox.columnId}>
                {mailbox.enabled ? t("emailTurnOff", locale) : t("emailTurnOn", locale)}
              </button>
            </ActionForm>
            <ActionForm
              action={deleteMailboxAction}
              success={t("emailDeleted", locale)}
              confirm={{
                title: t("confirmDeleteMailbox", locale),
                body: t("confirmDeleteMailboxBody", locale),
                confirmLabel: t("delete", locale),
                danger: true,
              }}
            >
              <input type="hidden" name="boardId" value={boardId} />
              <button className={buttonClass("ghost", "sm", "text-danger hover:text-danger")}>{t("delete", locale)}</button>
            </ActionForm>
          </div>
        </div>
      )}

      <form
        aria-busy={pending || undefined}
        aria-label={t("emailTitle", locale)}
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          if (provider && !signedIn) signIn(fd);
          else save(fd);
        }}
        className="space-y-3 border-t border-line pt-3"
      >
        <input type="hidden" name="boardId" value={boardId} />
        {providers.length > 0 && (
          <div className="space-y-1 sm:w-60">
            <label htmlFor={`${id}-method`} className={`block ${label}`}>
              {t("emailSignIn", locale)}
            </label>
            <select id={`${id}-method`} value={method} onChange={(e) => setMethod(e.target.value as MailboxAuthType)}>
              <option value="password">{t("emailPassword", locale)}</option>
              {providers.map((p) => (
                <option key={p} value={p}>
                  {MAIL_OAUTH_LABEL[p]}
                </option>
              ))}
            </select>
          </div>
        )}
        {provider && (
          <>
            <label className="block space-y-1">
              <span className={label}>{t("emailAddress", locale)}</span>
              <input
                name="username"
                type="email"
                required
                maxLength={320}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                aria-describedby={`${id}-oauth-hint`}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <p id={`${id}-oauth-hint`} className="text-xs text-ink-muted max-w-prose">
              {t("emailOauthHint", locale).replace("{provider}", providerName)}
              {provider === "microsoft" && ` ${t("emailOauthShared", locale)}`}
            </p>
          </>
        )}
        {!provider && (
          <>
            <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto]">
              <label className="block space-y-1">
                <span className={label}>{t("emailHost", locale)}</span>
                <input
                  name="host"
                  required
                  maxLength={253}
                  defaultValue={mailbox?.host ?? ""}
                  placeholder="imap.example.com"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label className="block space-y-1">
                <span className={label}>{t("emailSecurity", locale)}</span>
                <select name="security" value={security} onChange={(e) => changeSecurity(e.target.value as "tls" | "starttls")}>
                  <option value="tls">{t("emailSecurityTls", locale)}</option>
                  <option value="starttls">{t("emailSecurityStarttls", locale)}</option>
                </select>
              </label>
              <label className="block space-y-1 sm:w-28">
                <span className={label}>{t("emailPort", locale)}</span>
                <input
                  name="port"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={65535}
                  required
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                />
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className={label}>{t("emailUsername", locale)}</span>
                <input name="username" required maxLength={320} defaultValue={mailbox?.username ?? ""} autoComplete="off" spellCheck={false} />
              </label>
              <label className="block space-y-1">
                <span className={label}>{t("emailPassword", locale)}</span>
                <input
                  ref={passwordRef}
                  name="password"
                  type="password"
                  required={!hasPassword}
                  maxLength={1000}
                  autoComplete="new-password"
                  aria-describedby={`${id}-password-hint`}
                />
                <span id={`${id}-password-hint`} className="block text-xs text-ink-muted">
                  {hasPassword ? t("emailPasswordKeep", locale) : t("emailPasswordHint", locale)}
                </span>
              </label>
            </div>
          </>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1">
            <span className={label}>{t("emailFolder", locale)}</span>
            <input name="folder" maxLength={200} defaultValue={mailbox?.folder ?? "INBOX"} placeholder="INBOX" autoComplete="off" spellCheck={false} />
          </label>
          <label className="block space-y-1">
            <span className={label}>{t("emailColumn", locale)}</span>
            <select name="columnId" required defaultValue={mailbox?.columnId ?? columns[0]?.id ?? ""}>
              {columns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {!mailbox && <p className="text-xs text-ink-muted">{t("emailStartsOff", locale)}</p>}
        <div className="flex flex-wrap gap-2">
          <button className={buttonClass("primary")} disabled={pending || columns.length === 0}>
            {provider && !signedIn
              ? t("emailOauthConnect", locale).replace("{provider}", providerName)
              : mailbox
                ? t("save", locale)
                : t("emailAdd", locale)}
          </button>
          {signedIn && (
            <button
              type="button"
              disabled={pending}
              onClick={(e) => {
                const form = e.currentTarget.form;
                if (form?.reportValidity()) signIn(new FormData(form));
              }}
              className={buttonClass("secondary")}
            >
              {t("emailOauthReconnect", locale)}
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
