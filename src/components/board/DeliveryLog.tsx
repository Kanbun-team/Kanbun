"use client";

import RelativeTime from "@/components/ui/RelativeTime";
import { t, type DictKey, type Locale } from "@/lib/i18n";

// "Recent deliveries" of a board webhook or chat notification: a collapsed
// table with the result, status code, duration and attempts of each.

export interface DeliveryRow {
  id: string;
  event: string;
  status: "pending" | "success" | "failed";
  statusCode: number | null;
  durationMs: number | null;
  error: string | null;
  attempts: number;
  createdAt: string;
}

const DELIVERY_LABEL = {
  pending: "webhookDeliveryPending",
  success: "webhookDeliveryOk",
  failed: "webhookDeliveryFailed",
} as const satisfies Record<DeliveryRow["status"], DictKey>;

export const eventLabel = (event: string, locale: Locale) => t(`webhookEvent_${event.replace(".", "_")}` as DictKey, locale);

export default function DeliveryLog({
  deliveries,
  caption,
  locale,
}: {
  deliveries: DeliveryRow[];
  /** Screen reader caption of the table, naming the receiver. */
  caption: string;
  locale: Locale;
}) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer min-h-6 text-ink-muted hover:text-ink">
        {t("webhookDeliveries", locale)} ({deliveries.length})
      </summary>
      {deliveries.length === 0 ? (
        <p className="pt-2 text-ink-muted">{t("webhookNoDeliveries", locale)}</p>
      ) : (
        <div className="overflow-x-auto pt-2">
          <table className="w-full text-xs border-collapse">
            <caption className="sr-only">{caption}</caption>
            <thead>
              <tr className="border-b border-line text-left text-ink-muted">
                <th scope="col" className="py-1 pr-2 font-medium">{t("webhookColTime", locale)}</th>
                <th scope="col" className="py-1 pr-2 font-medium">{t("webhookColEvent", locale)}</th>
                <th scope="col" className="py-1 pr-2 font-medium">{t("webhookColResult", locale)}</th>
                <th scope="col" className="py-1 pr-2 font-medium">{t("webhookColDuration", locale)}</th>
                <th scope="col" className="py-1 font-medium">{t("webhookColAttempts", locale)}</th>
              </tr>
            </thead>
            <tbody>
              {deliveries.map((d) => (
                <tr key={d.id} className="border-b border-line last:border-0 align-top">
                  <td className="py-1 pr-2 whitespace-nowrap">
                    <RelativeTime iso={d.createdAt} locale={locale} />
                  </td>
                  <td className="py-1 pr-2 whitespace-nowrap">{eventLabel(d.event, locale)}</td>
                  <td
                    className={`py-1 pr-2 ${
                      d.status === "success" ? "text-success" : d.status === "failed" ? "text-danger" : "text-ink-muted"
                    }`}
                  >
                    {t(DELIVERY_LABEL[d.status], locale)}
                    {d.statusCode ? ` (HTTP ${d.statusCode})` : ""}
                    {d.status !== "success" && d.error && <span className="block text-ink-muted break-words">{d.error}</span>}
                  </td>
                  <td className="py-1 pr-2 whitespace-nowrap">{d.durationMs !== null ? `${d.durationMs} ms` : ""}</td>
                  <td className="py-1">{d.attempts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}
