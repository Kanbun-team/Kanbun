"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarPlus, Check, Copy } from "lucide-react";
import RelativeTime from "@/components/ui/RelativeTime";
import { useUi } from "@/components/ui/UiProvider";
import { buttonClass } from "@/components/ui/button";
import { formatDate, t, type Locale } from "@/lib/i18n";
import { issueCalendarFeedAction, revokeCalendarFeedAction } from "@/server/calendar-feed-actions";

export interface CalendarFeedState {
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

interface Urls {
  https: string;
  webcal: string;
}

export function CopyField({ label, value, locale, autoFocus }: { label: string; value: string; locale: Locale; autoFocus?: boolean }) {
  const id = useId();
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked (insecure context): select the text for a manual copy.
      (document.getElementById(id) as HTMLInputElement | null)?.select();
    }
  }
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          readOnly
          value={value}
          autoFocus={autoFocus}
          onFocus={(e) => e.currentTarget.select()}
          className="font-mono text-sm flex-1 min-w-0"
          spellCheck={false}
        />
        <button
          type="button"
          onClick={copy}
          className={buttonClass("secondary", "md", "h-auto shrink-0")}
          aria-label={`${copied ? t("copied", locale) : t("copy", locale)}: ${label}`}
        >
          {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
          <span className="hidden sm:inline">{copied ? t("copied", locale) : t("copy", locale)}</span>
        </button>
      </div>
      <span className="sr-only" aria-live="polite">
        {copied ? t("copied", locale) : ""}
      </span>
    </div>
  );
}

// The calendar subscription feed of the user (boardId null, in settings) or
// of one board (in the board header): create the address, shown once with
// copy buttons for https and webcal://, then replace it or turn it off.
export default function CalendarFeedPanel({
  locale,
  boardId,
  feed,
}: {
  locale: Locale;
  boardId: string | null;
  feed: CalendarFeedState | null;
}) {
  const ui = useUi();
  const router = useRouter();
  const [urls, setUrls] = useState<Urls | null>(null);
  const [pending, startTransition] = useTransition();

  function form() {
    const fd = new FormData();
    fd.set("boardId", boardId ?? "");
    return fd;
  }

  async function issue(replace: boolean) {
    if (
      replace &&
      !(await ui.confirm({
        title: t("calendarFeedRegenerateConfirm", locale),
        body: t("calendarFeedRegenerateConfirmBody", locale),
        confirmLabel: t("calendarFeedRegenerate", locale),
        danger: true,
      }))
    ) {
      return;
    }
    startTransition(async () => {
      const result = ui.report(await issueCalendarFeedAction(form()));
      if (!result.ok) return;
      setUrls({ https: result.data.https, webcal: result.data.webcal });
      router.refresh();
    });
  }

  async function revoke() {
    const ok = await ui.confirm({
      title: t("calendarFeedRevokeConfirm", locale),
      body: t("calendarFeedRevokeConfirmBody", locale),
      confirmLabel: t("calendarFeedRevoke", locale),
      danger: true,
    });
    if (!ok) return;
    startTransition(async () => {
      const result = ui.report(await revokeCalendarFeedAction(form()));
      if (!result.ok) return;
      setUrls(null);
      ui.toast({ message: t("calendarFeedRevokedToast", locale) });
      router.refresh();
    });
  }

  return (
    <div className="space-y-3" aria-busy={pending || undefined}>
      <p className="text-sm text-ink-muted max-w-prose">
        {t(boardId ? "calendarFeedBoardHint" : "calendarFeedPersonalHint", locale)}
      </p>

      {urls && (
        <div className="rounded-control border border-accent/50 bg-accent-soft p-3 space-y-3">
          <p className="text-sm text-ink-muted">{t("calendarFeedShownOnce", locale)}</p>
          <CopyField label={t("calendarFeedWebcalUrl", locale)} value={urls.webcal} locale={locale} autoFocus />
          <CopyField label={t("calendarFeedHttpsUrl", locale)} value={urls.https} locale={locale} />
          <div className="flex flex-wrap gap-2">
            <a href={urls.webcal} className={buttonClass("secondary", "md")}>
              <CalendarPlus size={16} aria-hidden />
              {t("calendarFeedOpenApp", locale)}
            </a>
            <button type="button" onClick={() => setUrls(null)} className={buttonClass("primary", "md")}>
              {t("done", locale)}
            </button>
          </div>
        </div>
      )}

      {feed ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex-1 min-w-[12rem] text-sm">
            <div className="font-medium">{t("calendarFeedActive", locale)}</div>
            <div className="text-xs text-ink-muted space-x-2">
              <code className="font-mono">{feed.prefix}…</code>
              <span>
                {t("calendarFeedCreated", locale)}: {formatDate(new Date(feed.createdAt), locale)}
              </span>
              <span>
                {t("calendarFeedLastFetched", locale)}:{" "}
                {feed.lastUsedAt ? <RelativeTime iso={feed.lastUsedAt} locale={locale} /> : t("calendarFeedNeverFetched", locale)}
              </span>
            </div>
          </div>
          <button type="button" className={buttonClass("secondary", "sm")} disabled={pending} onClick={() => issue(true)}>
            {t("calendarFeedRegenerate", locale)}
          </button>
          <button
            type="button"
            className={buttonClass("ghost", "sm", "text-danger hover:text-danger")}
            disabled={pending}
            onClick={revoke}
          >
            {t("calendarFeedRevoke", locale)}
          </button>
        </div>
      ) : (
        !urls && (
          <button type="button" className={buttonClass("primary")} disabled={pending} onClick={() => issue(false)}>
            <CalendarPlus size={16} aria-hidden />
            {t("calendarFeedCreate", locale)}
          </button>
        )
      )}
    </div>
  );
}
