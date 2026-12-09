"use client";

import Link from "next/link";
import { useEffect, useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Play, Square, Trash2 } from "lucide-react";
import { useUi } from "@/components/ui/UiProvider";
import { sendOrWarn } from "@/components/ui/offline";
import { buttonClass, iconButtonClass } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useSyncedState } from "@/lib/use-synced-state";
import { formatDate, t, type Locale } from "@/lib/i18n";
import type { ActionResult } from "@/lib/action-result";
import {
  durationInput,
  ENTRY_MAX_MINUTES,
  ESTIMATE_MAX_MINUTES,
  formatDuration,
  formatElapsed,
  parseDuration,
  TIME_NOTE_MAX,
} from "@/lib/time-tracking";
import {
  addTimeEntryAction,
  deleteTimeEntryAction,
  setCardEstimateAction,
  startTimerAction,
  stopTimerAction,
} from "@/server/time-tracking-actions";

// The card panel's time tracking (docs/TIME_TRACKING.md): the estimate, the
// time spent, a timer (one per person: starting it here stops the one
// running elsewhere), logging time by hand and the list of entries. Observers
// see the totals and the entries without any controls.

export interface TimeEntryView {
  id: string;
  minutes: number;
  /** ISO date-time. */
  startedAt: string;
  /** Null while the timer runs. */
  endedAt: string | null;
  note: string | null;
  userName: string | null;
  canDelete: boolean;
}

export interface MyTimer {
  cardId: string;
  boardId: string;
  cardTitle: string;
  /** ISO date-time. */
  startedAt: string;
}

export default function CardTimeTracking({
  cardId,
  estimate,
  spent,
  entries,
  myTimer,
  readOnly,
  locale,
}: {
  cardId: string;
  estimate: number | null;
  spent: number;
  entries: TimeEntryView[];
  myTimer: MyTimer | null;
  readOnly: boolean;
  locale: Locale;
}) {
  const headingId = useId();
  const router = useRouter();
  const ui = useUi();
  const [pending, startTransition] = useTransition();

  function run<T>(action: () => Promise<ActionResult<T>>, after?: (data: T) => void) {
    startTransition(async () => {
      const result = await sendOrWarn(ui, action);
      if (!result || !ui.report(result).ok) return;
      if (result.ok) after?.(result.data);
      router.refresh();
    });
  }

  const summary =
    estimate !== null
      ? t("timeSpentOfEstimate", locale)
          .replace("{spent}", formatDuration(spent, locale))
          .replace("{estimate}", formatDuration(estimate, locale))
      : spent > 0
        ? t("timeSpentOnly", locale).replace("{spent}", formatDuration(spent, locale))
        : t("timeNothingYet", locale);
  const over = estimate !== null && spent > estimate;

  return (
    <section
      aria-labelledby={headingId}
      data-time-tracking
      className={cn("bg-surface border border-line rounded-panel divide-y divide-line", pending && "opacity-80")}
    >
      <div className="p-4 space-y-2">
        <h3 id={headingId} className="text-sm font-medium text-ink-muted">
          {t("timeTitle", locale)}
        </h3>
        <p data-time-summary className={cn("text-sm tabular-nums", over && "text-warning font-medium")}>
          {summary}
          {over && <span className="sr-only">, {t("timeOverEstimate", locale)}</span>}
        </p>
        {!readOnly && <TimerControl cardId={cardId} myTimer={myTimer} locale={locale} run={run} />}
      </div>

      <EstimateEditor cardId={cardId} estimate={estimate} readOnly={readOnly} locale={locale} run={run} />

      {!readOnly && <LogTimeForm cardId={cardId} locale={locale} run={run} />}

      <EntryList entries={entries} locale={locale} readOnly={readOnly} run={run} />
    </section>
  );
}

type Run = <T>(action: () => Promise<ActionResult<T>>, after?: (data: T) => void) => void;

function TimerControl({
  cardId,
  myTimer,
  locale,
  run,
}: {
  cardId: string;
  myTimer: MyTimer | null;
  locale: Locale;
  run: Run;
}) {
  const here = myTimer?.cardId === cardId;
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (!here) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [here]);

  if (here && myTimer) {
    const elapsed = now === null ? 0 : now - new Date(myTimer.startedAt).getTime();
    return (
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          data-timer-stop
          onClick={() => run(() => stopTimerAction(cardId))}
          className={buttonClass("primary", "sm")}
        >
          <Square size={14} aria-hidden />
          {t("timerStop", locale)}
        </button>
        {/* Not a live region: a second-by-second announcement would drown everything else. */}
        <span role="timer" className="text-sm tabular-nums" aria-label={t("timerRunning", locale)}>
          {formatElapsed(elapsed)}
        </span>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <button
        type="button"
        data-timer-start
        onClick={() => run(() => startTimerAction(cardId))}
        className={buttonClass("secondary", "sm")}
      >
        <Play size={14} aria-hidden />
        {t("timerStart", locale)}
      </button>
      {myTimer && (
        <p className="text-xs text-ink-muted" data-timer-elsewhere>
          {t("timerElsewhere", locale).split("{card}")[0]}
          <Link href={`/tasks/${myTimer.boardId}/cards/${myTimer.cardId}`} className="underline hover:text-ink">
            {myTimer.cardTitle}
          </Link>
          {t("timerElsewhere", locale).split("{card}")[1] ?? ""}
        </p>
      )}
    </div>
  );
}

function EstimateEditor({
  cardId,
  estimate,
  readOnly,
  locale,
  run,
}: {
  cardId: string;
  estimate: number | null;
  readOnly: boolean;
  locale: Locale;
  run: Run;
}) {
  const id = useId();
  const errorId = useId();
  const [draft, setDraft] = useSyncedState(durationInput(estimate));
  const [error, setError] = useState(false);

  if (readOnly) {
    return (
      <dl className="p-4 space-y-1">
        <dt className="text-sm font-medium text-ink-muted">{t("timeEstimate", locale)}</dt>
        <dd className={estimate === null ? "text-sm text-ink-muted" : "tabular-nums"} data-time-estimate>
          {estimate === null ? t("timeNoEstimate", locale) : formatDuration(estimate, locale)}
        </dd>
      </dl>
    );
  }

  function save(text: string) {
    const trimmed = text.trim();
    const minutes = trimmed === "" ? null : parseDuration(trimmed);
    if (trimmed !== "" && (minutes === null || minutes < 1 || minutes > ESTIMATE_MAX_MINUTES)) {
      setError(true);
      return;
    }
    setError(false);
    if (minutes === estimate) {
      setDraft(durationInput(estimate));
      return;
    }
    setDraft(durationInput(minutes));
    run(() => setCardEstimateAction({ cardId, minutes }));
  }

  return (
    <div className="p-4 space-y-2">
      <label htmlFor={id} className="block text-sm font-medium text-ink-muted">
        {t("timeEstimate", locale)}
      </label>
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="text"
          autoComplete="off"
          data-time-estimate-input
          value={draft}
          maxLength={16}
          placeholder={t("timeDurationPlaceholder", locale)}
          aria-invalid={error || undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => save(draft)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              save(draft);
            } else if (e.key === "Escape") {
              setDraft(durationInput(estimate));
              setError(false);
            }
          }}
          className="!py-1 !text-sm w-full"
        />
        {estimate !== null && (
          <button
            type="button"
            onClick={() => save("")}
            aria-label={t("timeEstimateClear", locale)}
            title={t("timeEstimateClear", locale)}
            className={iconButtonClass("w-7 h-7 shrink-0 hover:text-danger")}
          >
            &times;
          </button>
        )}
      </div>
      {error && (
        <p id={errorId} role="alert" className="text-xs text-danger">
          {t("timeDurationInvalid", locale)}
        </p>
      )}
    </div>
  );
}

function LogTimeForm({ cardId, locale, run }: { cardId: string; locale: Locale; run: Run }) {
  const titleId = useId();
  const durationId = useId();
  const dateId = useId();
  const noteId = useId();
  const errorId = useId();
  const [duration, setDuration] = useState("");
  const [date, setDate] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState(false);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const minutes = parseDuration(duration);
    if (minutes === null || minutes < 1 || minutes > ENTRY_MAX_MINUTES) {
      setError(true);
      return;
    }
    setError(false);
    run(
      () => addTimeEntryAction({ cardId, minutes, date: date || undefined, note: note.trim() || undefined }),
      () => {
        setDuration("");
        setNote("");
      }
    );
  }

  return (
    <form onSubmit={submit} className="p-4 space-y-2" data-time-log aria-labelledby={titleId}>
      <p id={titleId} className="text-sm font-medium text-ink-muted">
        {t("timeLog", locale)}
      </p>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <label htmlFor={durationId} className="block text-xs text-ink-muted">
            {t("timeDuration", locale)}
          </label>
          <input
            id={durationId}
            type="text"
            autoComplete="off"
            data-time-duration
            value={duration}
            maxLength={16}
            placeholder={t("timeDurationPlaceholder", locale)}
            aria-invalid={error || undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(e) => setDuration(e.target.value)}
            className="!py-1 !text-sm w-full"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={dateId} className="block text-xs text-ink-muted">
            {t("timeDate", locale)}
          </label>
          <input
            id={dateId}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="!py-1 !text-sm w-full"
          />
        </div>
      </div>
      <div className="space-y-1">
        <label htmlFor={noteId} className="block text-xs text-ink-muted">
          {t("timeNote", locale)}
        </label>
        <input
          id={noteId}
          type="text"
          value={note}
          maxLength={TIME_NOTE_MAX}
          onChange={(e) => setNote(e.target.value)}
          className="!py-1 !text-sm w-full"
        />
      </div>
      {error && (
        <p id={errorId} role="alert" className="text-xs text-danger">
          {t("timeEntryInvalid", locale)}
        </p>
      )}
      <button className={buttonClass("secondary", "sm")}>{t("timeLogAdd", locale)}</button>
    </form>
  );
}

function EntryList({
  entries,
  locale,
  readOnly,
  run,
}: {
  entries: TimeEntryView[];
  locale: Locale;
  readOnly: boolean;
  run: Run;
}) {
  const ui = useUi();
  if (entries.length === 0) return null;

  async function remove(entry: TimeEntryView, label: string) {
    const ok = await ui.confirm({
      title: t("timeEntryDeleteTitle", locale),
      body: label,
      confirmLabel: t("delete", locale),
      danger: true,
    });
    if (ok) run(() => deleteTimeEntryAction(entry.id));
  }

  return (
    <div className="p-4 space-y-2">
      <h4 className="text-sm font-medium text-ink-muted">{t("timeEntries", locale)}</h4>
      <ul className="space-y-2" data-time-entries>
        {entries.map((entry) => {
          const who = entry.userName ?? t("deletedUser", locale);
          const value = entry.endedAt ? formatDuration(entry.minutes, locale) : t("timerRunningShort", locale);
          const label = t("timeEntryLabel", locale)
            .replace("{value}", value)
            .replace("{name}", who)
            .replace("{date}", formatDate(new Date(entry.startedAt), locale));
          return (
            <li key={entry.id} data-time-entry={entry.id} className="flex items-start gap-2 text-sm">
              <div className="flex-1 min-w-0">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium tabular-nums">{value}</span>
                  <span className="text-ink-muted truncate">{who}</span>
                  <span className="text-xs text-ink-muted">{formatDate(new Date(entry.startedAt), locale)}</span>
                </p>
                {entry.note && <p className="text-ink-muted break-words">{entry.note}</p>}
              </div>
              {!readOnly && entry.canDelete && (
                <button
                  type="button"
                  onClick={() => remove(entry, label)}
                  aria-label={`${t("timeEntryDelete", locale)}: ${label}`}
                  title={t("timeEntryDelete", locale)}
                  className={iconButtonClass("w-7 h-7 shrink-0 hover:text-danger")}
                >
                  <Trash2 size={14} aria-hidden />
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
