"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { ExternalLink, Link2, X } from "lucide-react";
import { CopyField } from "@/components/CalendarFeedPanel";
import RelativeTime from "@/components/ui/RelativeTime";
import { useUi } from "@/components/ui/UiProvider";
import { buttonClass, iconButtonClass } from "@/components/ui/button";
import { formatDate, t, type Locale } from "@/lib/i18n";
import { SHARE_EXPIRY_DAYS } from "@/lib/share-links";
import { issueShareLinkAction, revokeShareLinkAction } from "@/server/share-link-actions";

export interface ShareLinkState {
  prefix: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  /** Past its expiry: the URL answers 404 until a new link is made. */
  expired: boolean;
}

function expiryLabel(days: number, locale: Locale): string {
  return days === 0 ? t("shareLinkExpiryNever", locale) : t("shareLinkExpiryDays", locale).replace("{days}", String(days));
}

// The board's read-only share link (src/server/share-links.ts): turn it on,
// shown once with a copy button, then replace it ("New link") or turn it off.
function ShareLinkPanel({ boardId, link, locale }: { boardId: string; link: ShareLinkState | null; locale: Locale }) {
  const ui = useUi();
  const router = useRouter();
  const expiryId = useId();
  const [url, setUrl] = useState<string | null>(null);
  const [expiry, setExpiry] = useState("0");
  const [pending, startTransition] = useTransition();
  const expired = !!link?.expired;

  function form(withExpiry: boolean) {
    const fd = new FormData();
    fd.set("boardId", boardId);
    if (withExpiry) fd.set("expiresInDays", expiry);
    return fd;
  }

  async function issue(replace: boolean) {
    if (
      replace &&
      !(await ui.confirm({
        title: t("shareLinkRegenerateConfirm", locale),
        body: t("shareLinkRegenerateConfirmBody", locale),
        confirmLabel: t("shareLinkRegenerate", locale),
        danger: true,
      }))
    ) {
      return;
    }
    startTransition(async () => {
      const result = ui.report(await issueShareLinkAction(form(!replace)));
      if (!result.ok) return;
      setUrl(result.data.url);
      router.refresh();
    });
  }

  async function revoke() {
    const ok = await ui.confirm({
      title: t("shareLinkRevokeConfirm", locale),
      body: t("shareLinkRevokeConfirmBody", locale),
      confirmLabel: t("shareLinkRevoke", locale),
      danger: true,
    });
    if (!ok) return;
    startTransition(async () => {
      const result = ui.report(await revokeShareLinkAction(form(false)));
      if (!result.ok) return;
      setUrl(null);
      ui.toast({ message: t("shareLinkRevokedToast", locale) });
      router.refresh();
    });
  }

  return (
    <div className="space-y-3" aria-busy={pending || undefined}>
      <p className="text-sm text-ink-muted max-w-prose">{t("shareLinkHint", locale)}</p>

      {url && (
        <div className="rounded-control border border-accent/50 bg-accent-soft p-3 space-y-3">
          <p className="text-sm text-ink-muted">{t("shareLinkShownOnce", locale)}</p>
          <CopyField label={t("shareLinkUrl", locale)} value={url} locale={locale} autoFocus />
          <div className="flex flex-wrap gap-2">
            <a href={url} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", "md")}>
              <ExternalLink size={16} aria-hidden />
              {t("shareLinkOpen", locale)}
            </a>
            <button type="button" onClick={() => setUrl(null)} className={buttonClass("primary", "md")}>
              {t("done", locale)}
            </button>
          </div>
        </div>
      )}

      {link ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex-1 min-w-[12rem] text-sm">
            <div className={expired ? "font-medium text-danger" : "font-medium"}>
              {t(expired ? "shareLinkExpired" : "shareLinkActive", locale)}
            </div>
            <div className="text-xs text-ink-muted flex flex-wrap gap-x-2">
              <code className="font-mono">{link.prefix}…</code>
              <span>
                {t("shareLinkCreated", locale)}: {formatDate(new Date(link.createdAt), locale)}
              </span>
              <span>
                {t("shareLinkExpires", locale)}:{" "}
                {link.expiresAt ? formatDate(new Date(link.expiresAt), locale) : t("shareLinkExpiryNever", locale)}
              </span>
              <span>
                {t("shareLinkLastOpened", locale)}:{" "}
                {link.lastUsedAt ? <RelativeTime iso={link.lastUsedAt} locale={locale} /> : t("shareLinkNeverOpened", locale)}
              </span>
            </div>
          </div>
          <button type="button" className={buttonClass("secondary", "sm")} disabled={pending} onClick={() => issue(true)}>
            {t("shareLinkRegenerate", locale)}
          </button>
          <button
            type="button"
            className={buttonClass("ghost", "sm", "text-danger hover:text-danger")}
            disabled={pending}
            onClick={revoke}
          >
            {t("shareLinkRevoke", locale)}
          </button>
        </div>
      ) : (
        !url && (
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <label htmlFor={expiryId} className="block text-sm font-medium">
                {t("shareLinkExpiry", locale)}
              </label>
              <select id={expiryId} value={expiry} onChange={(e) => setExpiry(e.target.value)}>
                {SHARE_EXPIRY_DAYS.map((days) => (
                  <option key={days} value={String(days)}>
                    {expiryLabel(days, locale)}
                  </option>
                ))}
              </select>
            </div>
            <button type="button" className={buttonClass("primary")} disabled={pending} onClick={() => issue(false)}>
              <Link2 size={16} aria-hidden />
              {t("shareLinkCreate", locale)}
            </button>
          </div>
        )
      )}
    </div>
  );
}

// "Share link" in the board header, for board owners and admins.
export default function BoardShareLink({
  boardId,
  boardName,
  link,
  locale,
}: {
  boardId: string;
  boardName: string;
  link: ShareLinkState | null;
  locale: Locale;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="inline-flex items-center gap-1.5 rounded-control px-3 py-1 hover:bg-ink/5"
      >
        <Link2 size={16} aria-hidden />
        {/* Icon only on a phone, where the header row is full. */}
        <span className="sr-only sm:not-sr-only">{t("shareLinkTitle", locale)}</span>
      </button>
      <ModalOverlay
        isOpen={open}
        onOpenChange={setOpen}
        isDismissable
        className="fixed inset-0 z-[100] bg-black/40 flex items-center justify-center p-4"
      >
        <Modal className="w-full max-w-lg rounded-panel bg-raised text-ink shadow-float border border-line">
          <Dialog className="p-5 outline-none space-y-3">
            <div className="flex items-start justify-between gap-3">
              <Heading slot="title" className="text-lg font-semibold break-words min-w-0">
                {t("shareLinkBoardTitle", locale).replace("{board}", boardName)}
              </Heading>
              <button
                type="button"
                className={iconButtonClass("-mr-2 -mt-1 shrink-0")}
                aria-label={t("close", locale)}
                onClick={() => setOpen(false)}
              >
                <X size={16} aria-hidden />
              </button>
            </div>
            <ShareLinkPanel boardId={boardId} link={link} locale={locale} />
          </Dialog>
        </Modal>
      </ModalOverlay>
    </>
  );
}
