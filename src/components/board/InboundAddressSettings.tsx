"use client";

import { CopyField } from "@/components/CalendarFeedPanel";
import ActionForm from "@/components/ui/ActionForm";
import RelativeTime from "@/components/ui/RelativeTime";
import { buttonClass } from "@/components/ui/button";
import { t, type Locale } from "@/lib/i18n";
import {
  deleteInboundAddressAction,
  issueInboundAddressAction,
  setInboundColumnAction,
  setInboundEnabledAction,
} from "@/server/inbound-email-actions";

export interface InboundAddressRow {
  address: string;
  columnId: string | null;
  enabled: boolean;
  lastReceivedAt: string | null;
}

// Board settings: the board's own email address, shown when the instance has
// an inbound mail domain (src/server/inbound-http.ts).
export default function InboundAddressSettings({
  boardId,
  row,
  columns,
  locale,
}: {
  boardId: string;
  row: InboundAddressRow | null;
  columns: { id: string; name: string }[];
  locale: Locale;
}) {
  const label = "text-sm text-ink-muted";
  const saved = t("savedToast", locale);

  const columnSelect = (
    <label className="block space-y-1 flex-1 min-w-[12rem]">
      <span className={label}>{t("emailColumn", locale)}</span>
      <select key={row?.columnId ?? ""} name="columnId" required defaultValue={row?.columnId ?? columns[0]?.id ?? ""}>
        {columns.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <section aria-labelledby="inbound-title" id="email-address" className="bg-surface border border-line rounded-panel p-4 space-y-4 scroll-mt-20">
      <div className="space-y-1">
        <h2 id="inbound-title" className="text-md font-semibold">
          {t("inboundTitle", locale)}
        </h2>
        <p className="text-sm text-ink-muted max-w-prose">{t("inboundHint", locale)}</p>
      </div>

      {row ? (
        <>
          <CopyField label={t("inboundAddress", locale)} value={row.address} locale={locale} />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
            <span className={`rounded-control border border-line px-1.5 py-0.5 ${row.enabled ? "text-ink" : ""}`}>
              {row.enabled ? t("emailOn", locale) : t("emailOff", locale)}
            </span>
            <span>
              {t("inboundLastReceived", locale)}:{" "}
              {row.lastReceivedAt ? <RelativeTime iso={row.lastReceivedAt} locale={locale} /> : t("emailNever", locale)}
            </span>
          </div>
          {!row.enabled && <p className="text-xs text-ink-muted">{t("inboundOffHint", locale)}</p>}
          {!row.columnId && <p className="text-xs text-danger">{t("inboundColumnGone", locale)}</p>}

          <ActionForm action={setInboundColumnAction} success={saved} className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="boardId" value={boardId} />
            {columnSelect}
            <button className={buttonClass("secondary")}>{t("save", locale)}</button>
          </ActionForm>

          <div className="flex flex-wrap gap-2 border-t border-line pt-3">
            <ActionForm action={setInboundEnabledAction} success={saved}>
              <input type="hidden" name="boardId" value={boardId} />
              <input type="hidden" name="enabled" value={String(!row.enabled)} />
              <button className={buttonClass("secondary", "sm")}>
                {row.enabled ? t("emailTurnOff", locale) : t("emailTurnOn", locale)}
              </button>
            </ActionForm>
            <ActionForm
              action={issueInboundAddressAction}
              success={t("inboundCreated", locale)}
              confirm={{
                title: t("confirmNewInbound", locale),
                body: t("confirmNewInboundBody", locale),
                confirmLabel: t("inboundNew", locale),
                danger: true,
              }}
            >
              <input type="hidden" name="boardId" value={boardId} />
              <button className={buttonClass("secondary", "sm")}>{t("inboundNew", locale)}</button>
            </ActionForm>
            <ActionForm
              action={deleteInboundAddressAction}
              success={t("inboundDeleted", locale)}
              confirm={{
                title: t("confirmDeleteInbound", locale),
                body: t("confirmDeleteInboundBody", locale),
                confirmLabel: t("delete", locale),
                danger: true,
              }}
            >
              <input type="hidden" name="boardId" value={boardId} />
              <button className={buttonClass("ghost", "sm", "text-danger hover:text-danger")}>{t("delete", locale)}</button>
            </ActionForm>
          </div>
        </>
      ) : (
        <ActionForm action={issueInboundAddressAction} success={t("inboundCreated", locale)} className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="boardId" value={boardId} />
          {columnSelect}
          <button className={buttonClass("primary")} disabled={columns.length === 0}>
            {t("inboundCreate", locale)}
          </button>
        </ActionForm>
      )}
    </section>
  );
}
