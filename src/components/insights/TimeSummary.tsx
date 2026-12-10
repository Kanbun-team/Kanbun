import { t, tn, type Locale } from "@/lib/i18n";
import { formatDuration } from "@/lib/time-tracking";
import { tableClass } from "@/components/insights/charts";
import type { BoardTimeSummary } from "@/server/time-tracking";

/**
 * The board's time summary (docs/TIME_TRACKING.md), on the insights page:
 * totals, then by column and by person. Nothing at all on a board without
 * time logged or estimates.
 */
export default function TimeSummary({
  summary,
  columns,
  locale,
}: {
  summary: BoardTimeSummary;
  columns: { id: string; name: string }[];
  locale: Locale;
}) {
  if (summary.cards === 0) return null;
  const duration = (minutes: number) => formatDuration(minutes, locale);
  // No estimate is not an estimate of zero.
  const estimated = (minutes: number) => (minutes > 0 ? duration(minutes) : "–");
  const totals = [
    ["timeSpent", duration(summary.spent), "time-spent"],
    ["insightsTimeEstimated", estimated(summary.estimate), "time-estimate"],
  ] as const;

  return (
    <section aria-labelledby="time-title" className="rounded-panel border border-line bg-surface p-4 sm:p-6 space-y-3 min-w-0">
      <h2 id="time-title" className="text-lg font-semibold">
        {t("timeTitle", locale)}
      </h2>
      <p className="text-sm text-ink-muted max-w-prose">{t("insightsTimeHelp", locale)}</p>
      <dl className="grid grid-cols-2 gap-3 max-w-md">
        {totals.map(([label, value, testId]) => (
          <div key={label} className="rounded-card border border-line bg-raised p-3">
            <dt className="text-sm text-ink-muted">{t(label, locale)}</dt>
            <dd className="text-lg font-semibold tabular-nums" data-testid={testId}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {summary.over > 0 && (
        <p className="text-sm text-warning font-medium">{tn("insightsTimeOver", summary.over, locale)}</p>
      )}

      <h3 className="text-base font-medium pt-2">{t("insightsTimeByColumn", locale)}</h3>
      <div className="overflow-x-auto">
        <table className={tableClass}>
          <caption className="sr-only">{t("insightsTimeByColumn", locale)}</caption>
          <thead>
            <tr>
              <th scope="col">{t("insightsColumn", locale)}</th>
              <th scope="col">{t("timeSpent", locale)}</th>
              <th scope="col">{t("insightsTimeEstimated", locale)}</th>
            </tr>
          </thead>
          <tbody>
            {columns.map((c) => {
              const row = summary.byColumn.get(c.id);
              if (!row) return null;
              return (
                <tr key={c.id}>
                  <th scope="row" className="!text-ink !font-normal">{c.name}</th>
                  <td>{duration(row.spent)}</td>
                  <td>{estimated(row.estimate)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {summary.byPerson.length > 0 && (
        <>
          <h3 className="text-base font-medium pt-2">{t("insightsTimeByPerson", locale)}</h3>
          <div className="overflow-x-auto">
            <table className={tableClass}>
              <caption className="sr-only">{t("insightsTimeByPerson", locale)}</caption>
              <thead>
                <tr>
                  <th scope="col">{t("insightsTimePerson", locale)}</th>
                  <th scope="col">{t("timeSpent", locale)}</th>
                </tr>
              </thead>
              <tbody>
                {summary.byPerson.map((p) => (
                  <tr key={p.userId ?? "deleted"}>
                    <th scope="row" className="!text-ink !font-normal">{p.name ?? t("deletedUser", locale)}</th>
                    <td>{duration(p.spent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
