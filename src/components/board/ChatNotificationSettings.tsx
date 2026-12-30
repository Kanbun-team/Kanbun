"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import ActionForm from "@/components/ui/ActionForm";
import DeliveryLog, { eventLabel, type DeliveryRow } from "@/components/board/DeliveryLog";
import { useUi } from "@/components/ui/UiProvider";
import { buttonClass } from "@/components/ui/button";
import { t, tn, type DictKey, type Locale } from "@/lib/i18n";
import {
  createChatWebhookAction,
  deleteChatWebhookAction,
  setChatWebhookActiveAction,
  testChatWebhookAction,
  updateChatWebhookAction,
} from "@/server/chat-notification-actions";

export interface ChatWebhookRow {
  id: string;
  provider: string;
  name: string;
  /** Host and last characters of the URL; the URL itself never leaves the server. */
  urlHint: string;
  events: string[];
  active: boolean;
  failureCount: number;
  deliveries: DeliveryRow[];
}

const PROVIDER_LABEL: Record<string, DictKey> = {
  slack: "chatProviderSlack",
  discord: "chatProviderDiscord",
  mattermost: "chatProviderMattermost",
  teams: "chatProviderTeams",
};

/** What each service's incoming webhook URL looks like. */
const URL_PLACEHOLDER: Record<string, string> = {
  slack: "https://hooks.slack.com/services/…",
  discord: "https://discord.com/api/webhooks/…",
  mattermost: "https://chat.example.com/hooks/…",
  teams: "https://….environment.api.powerplatform.com/powerautomate/automations/direct/workflows/…",
};

const providerLabel = (provider: string, locale: Locale) =>
  PROVIDER_LABEL[provider] ? t(PROVIDER_LABEL[provider], locale) : provider;

const displayName = (c: ChatWebhookRow, locale: Locale) => c.name || providerLabel(c.provider, locale);

// Board settings: chat notifications (Slack, Discord, Mattermost, Teams incoming
// webhooks). Providers, events and limits come from the server
// (src/lib/chat-notifications.ts).
export default function ChatNotificationSettings({
  boardId,
  targets,
  providers,
  events,
  max,
  failureLimit,
  locale,
}: {
  boardId: string;
  targets: ChatWebhookRow[];
  providers: string[];
  events: string[];
  max: number;
  failureLimit: number;
  locale: Locale;
}) {
  const ui = useUi();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [editing, setEditing] = useState<string | null>(null);

  function test(id: string) {
    const fd = new FormData();
    fd.set("chatWebhookId", id);
    startTransition(async () => {
      const result = ui.report(await testChatWebhookAction(fd));
      if (!result.ok) return;
      ui.toast(
        result.data.ok
          ? { message: t("chatTestOk", locale).replace("{status}", String(result.data.status)) }
          : { message: t("chatTestFailed", locale), tone: "error" }
      );
      router.refresh();
    });
  }

  return (
    <section aria-labelledby="chat-title" className="bg-surface border border-line rounded-panel p-4 space-y-4">
      <div className="space-y-1">
        <h2 id="chat-title" className="text-md font-semibold">
          {t("chatTitle", locale)}
        </h2>
        <p className="text-sm text-ink-muted max-w-prose">{t("chatHint", locale)}</p>
      </div>

      {targets.length === 0 ? (
        <p className="text-sm text-ink-muted">{t("chatNone", locale)}</p>
      ) : (
        <ul className="space-y-3" aria-label={t("chatTitle", locale)}>
          {targets.map((c) => (
            <li key={c.id} className="rounded-control border border-line p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium min-w-0 break-words">{displayName(c, locale)}</span>
                {c.name && <span className="text-sm text-ink-muted">{providerLabel(c.provider, locale)}</span>}
                <code className="font-mono text-sm text-ink-muted break-all flex-1 min-w-0">{c.urlHint}</code>
                <span
                  className={`text-xs rounded-control border border-line px-1.5 py-0.5 ${c.active ? "text-ink" : "text-ink-muted"}`}
                >
                  {c.active ? t("webhookActive", locale) : t("webhookInactive", locale)}
                </span>
              </div>
              <p className="text-xs text-ink-muted">{c.events.map((e) => eventLabel(e, locale)).join(", ")}</p>
              {c.failureCount > 0 && (
                <p className="text-xs text-danger">
                  {tn("webhookFailing", c.failureCount, locale).replace("{limit}", String(failureLimit))}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={pending} onClick={() => test(c.id)} className={buttonClass("secondary", "sm")}>
                  {t("webhookTest", locale)}
                </button>
                <button
                  type="button"
                  aria-expanded={editing === c.id}
                  aria-controls={`chat-edit-${c.id}`}
                  onClick={() => setEditing(editing === c.id ? null : c.id)}
                  className={buttonClass("secondary", "sm")}
                >
                  {t("edit", locale)}
                </button>
                <ActionForm action={setChatWebhookActiveAction}>
                  <input type="hidden" name="chatWebhookId" value={c.id} />
                  <input type="hidden" name="active" value={String(!c.active)} />
                  <button className={buttonClass("secondary", "sm")}>
                    {c.active ? t("webhookDisable", locale) : t("webhookEnable", locale)}
                  </button>
                </ActionForm>
                <ActionForm
                  action={deleteChatWebhookAction}
                  success={t("chatDeleted", locale)}
                  confirm={{
                    title: t("confirmDeleteChat", locale),
                    body: t("confirmDeleteChatBody", locale).replace("{name}", `${displayName(c, locale)} (${c.urlHint})`),
                    confirmLabel: t("delete", locale),
                    danger: true,
                  }}
                >
                  <input type="hidden" name="chatWebhookId" value={c.id} />
                  <button className={buttonClass("ghost", "sm", "text-danger hover:text-danger")}>{t("delete", locale)}</button>
                </ActionForm>
              </div>
              {editing === c.id && (
                <div id={`chat-edit-${c.id}`}>
                  <ChatForm
                    target={c}
                    providers={providers}
                    events={events}
                    locale={locale}
                    onDone={() => setEditing(null)}
                  />
                </div>
              )}
              <DeliveryLog
                deliveries={c.deliveries}
                caption={t("webhookDeliveriesCaption", locale).replace("{url}", `${displayName(c, locale)} (${c.urlHint})`)}
                locale={locale}
              />
            </li>
          ))}
        </ul>
      )}

      {targets.length >= max ? (
        <p className="text-sm text-ink-muted border-t border-line pt-3">{t("chatLimit", locale).replace("{max}", String(max))}</p>
      ) : (
        <div className="border-t border-line pt-3">
          <ChatForm boardId={boardId} providers={providers} events={events} locale={locale} />
        </div>
      )}
    </section>
  );
}

/** Adds a destination (with `boardId`) or edits one (with `target`). */
function ChatForm({
  boardId,
  target,
  providers,
  events,
  locale,
  onDone,
}: {
  boardId?: string;
  target?: ChatWebhookRow;
  providers: string[];
  events: string[];
  locale: Locale;
  onDone?: () => void;
}) {
  const ui = useUi();
  const router = useRouter();
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [pending, startTransition] = useTransition();
  const [provider, setProvider] = useState(target?.provider ?? providers[0]);
  const label = "text-sm text-ink-muted";

  function submit(fd: FormData) {
    startTransition(async () => {
      const result = target ? await updateChatWebhookAction(fd) : await createChatWebhookAction(fd);
      if (!ui.report<unknown>(result).ok) return;
      formRef.current?.reset();
      setProvider(target?.provider ?? providers[0]);
      ui.toast({ message: target ? t("savedToast", locale) : t("chatAdded", locale) });
      onDone?.();
      router.refresh();
    });
  }

  return (
    <form
      ref={formRef}
      aria-busy={pending || undefined}
      aria-label={target ? `${t("edit", locale)}: ${displayName(target, locale)}` : t("chatAdd", locale)}
      onSubmit={(e) => {
        e.preventDefault();
        submit(new FormData(e.currentTarget));
      }}
      className="space-y-3"
    >
      {boardId && <input type="hidden" name="boardId" value={boardId} />}
      {target && <input type="hidden" name="chatWebhookId" value={target.id} />}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1">
          <span className={label}>{t("chatProvider", locale)}</span>
          <select name="provider" value={provider} onChange={(e) => setProvider(e.target.value)}>
            {providers.map((p) => (
              <option key={p} value={p}>
                {providerLabel(p, locale)}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1">
          <span className={label}>{t("chatName", locale)}</span>
          <input name="name" maxLength={80} defaultValue={target?.name ?? ""} placeholder="#team" autoComplete="off" />
        </label>
      </div>
      <label className="block space-y-1">
        <span className={label}>{t("chatUrl", locale)}</span>
        <input
          name="url"
          type="url"
          required={!target}
          maxLength={2000}
          placeholder={URL_PLACEHOLDER[provider] ?? URL_PLACEHOLDER.slack}
          aria-describedby={`${id}-url-hint`}
          autoComplete="off"
          spellCheck={false}
        />
        <span id={`${id}-url-hint`} className="block text-xs text-ink-muted">
          {target ? t("chatUrlKeep", locale).replace("{hint}", target.urlHint) : t("chatUrlHint", locale)}
        </span>
      </label>
      <fieldset className="space-y-1">
        <legend className={label}>{t("chatEvents", locale)}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
          {events.map((ev) => (
            <label key={ev} className="inline-flex items-center gap-1.5 min-h-6 cursor-pointer text-sm">
              <input type="checkbox" name="events" value={ev} defaultChecked={target ? target.events.includes(ev) : true} />
              {eventLabel(ev, locale)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <button className={buttonClass("primary")} disabled={pending}>
          {target ? t("save", locale) : t("chatAdd", locale)}
        </button>
        {onDone && (
          <button type="button" onClick={onDone} className={buttonClass("secondary")}>
            {t("cancel", locale)}
          </button>
        )}
      </div>
    </form>
  );
}
