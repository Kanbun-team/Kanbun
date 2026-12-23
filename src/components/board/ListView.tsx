"use client";

import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, ArrowUpDown, Clock, Lock } from "lucide-react";
import Avatar from "@/components/Avatar";
import TagChip from "@/components/ui/TagChip";
import { cn } from "@/lib/utils";
import { formatDate, intlLocale, t, tn, type DictKey, type Locale } from "@/lib/i18n";
import { priorityLabel } from "@/lib/labels";
import { relativeDeadline } from "@/lib/deadline";
import { sortRows, type ListRow, type SortDirection, type SortKey } from "@/lib/board-views";
import { formatFieldValue, type FieldDef } from "@/lib/custom-fields";
import { summarizeTime, timePill } from "@/lib/time-tracking";
import { useSelection, useSelectionVersion } from "./selection";
import type { ColumnDTO } from "./types";

// Tags have no natural order, so that column is not sortable.
const HEADERS: [SortKey | null, DictKey, string][] = [
  ["title", "cardTitle", "min-w-[16rem]"],
  ["column", "listColumn", "min-w-[8rem]"],
  ["assignees", "cardAssignees", "min-w-[10rem]"],
  [null, "cardTags", "min-w-[8rem]"],
  ["priority", "cardPriority", "min-w-[6rem]"],
  ["deadline", "cardDeadline", "min-w-[8rem]"],
  ["subtasks", "cardSubtasks", "min-w-[6rem]"],
];

const NO_FIELDS: FieldDef[] = [];

// Time spent against the estimate, like the card face pill: amber once the
// estimate is passed, said in words for screen readers.
function TimeCell({ time, locale }: { time: ListRow["card"]["time"]; locale: Locale }) {
  const pill = timePill(time, locale);
  return (
    <td className="px-3.5 py-2 align-top whitespace-nowrap text-sm tabular-nums">
      {pill && (
        <span className={pill.over ? "text-warning font-medium" : "text-ink-muted"}>
          {pill.text}
          {pill.over && <span className="sr-only">, {t("timeOverEstimate", locale)}</span>}
        </span>
      )}
    </td>
  );
}

// Every card on the board (after filters) as a sortable table. Clicking a
// title opens the card in the side panel, like on the board. People who can
// edit the board get a checkbox per row to select cards (docs/BULK_EDIT.md):
// Shift selects the range from the last checkbox, the header one all rows.
export default function ListView({
  boardId,
  columns,
  fields = NO_FIELDS,
  showTime = false,
  locale,
  filtering,
}: {
  boardId: string;
  /** Columns holding only the cards that pass the current filters. */
  columns: ColumnDTO[];
  /** The board's custom fields: one column each, after the built-in ones. */
  fields?: FieldDef[];
  /** Whether the board has time logged or estimates: adds the Time column and its totals. */
  showTime?: boolean;
  locale: Locale;
  filtering: boolean;
}) {
  const [sort, setSort] = useState<{ key: SortKey; direction: SortDirection }>({ key: "column", direction: "ascending" });
  const rows = useMemo(() => {
    const all: ListRow[] = columns.flatMap((col, columnIndex) =>
      col.cards.map((card) => ({ card, columnName: col.name, columnIndex }))
    );
    return sortRows(all, sort.key, sort.direction, intlLocale(locale), fields);
  }, [columns, sort, locale, fields]);
  // A field deleted while it was the sort key: fall back to board order.
  if (sort.key.startsWith("field:") && !fields.some((f) => `field:${f.id}` === sort.key)) {
    setSort({ key: "column", direction: "ascending" });
  }

  // The selection Board shares (none for observers).
  const selection = useSelection();
  useSelectionVersion(selection);
  const anchor = useRef<string | null>(null);
  const ids = rows.map((r) => r.card.id);
  const selectedHere = selection ? ids.filter((id) => selection.has(id)).length : 0;
  const allSelected = ids.length > 0 && selectedHere === ids.length;
  const selectAll = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = selectedHere > 0 && !allSelected;
  });

  function pick(cardId: string, range: boolean) {
    if (!selection) return;
    const from = anchor.current ? ids.indexOf(anchor.current) : -1;
    const to = ids.indexOf(cardId);
    if (range && from >= 0 && to >= 0) {
      selection.set(ids.slice(Math.min(from, to), Math.max(from, to) + 1), !selection.has(cardId));
    } else {
      selection.toggle(cardId);
    }
    anchor.current = cardId;
  }

  // Ctrl, Cmd or Shift and a click on a title selects, like on the board;
  // while cards are selected, so does a plain click.
  function onTitleClick(e: MouseEvent, cardId: string) {
    if (!selection) return;
    if (!(e.metaKey || e.ctrlKey || e.shiftKey || selection.size > 0)) return;
    e.preventDefault();
    pick(cardId, e.shiftKey);
  }

  function toggle(key: SortKey) {
    setSort((prev) =>
      prev.key === key
        ? { key, direction: prev.direction === "ascending" ? "descending" : "ascending" }
        : { key, direction: "ascending" }
    );
  }

  // The last card with time lost it while the list was sorted by time.
  if (sort.key === "time" && !showTime) setSort({ key: "column", direction: "ascending" });
  const totals = showTime
    ? summarizeTime(rows.map(({ card, columnIndex }) => ({ columnId: String(columnIndex), spent: card.time?.spent ?? 0, estimate: card.time?.estimate ?? null })))
    : null;
  const totalText = totals && timePill({ spent: totals.spent, estimate: totals.estimate || null }, locale);

  if (rows.length === 0) {
    return filtering ? null : <p className="text-ink-muted px-1">{t("listEmpty", locale)}</p>;
  }

  return (
    <div
      role="region"
      aria-label={t("listCaption", locale)}
      tabIndex={0}
      className="relative -mx-4 sm:mx-0 overflow-x-auto bg-surface border-y sm:border border-line sm:rounded-panel outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <table className="w-full text-left text-base border-collapse">
        <caption className="sr-only">{t("listCaption", locale)}</caption>
        <thead>
          <tr className="border-b border-line">
            {selection && (
              <th scope="col" className="w-0 pl-3.5 pr-0 py-1.5">
                <input
                  ref={selectAll}
                  type="checkbox"
                  aria-label={t("listSelectAll", locale)}
                  checked={allSelected}
                  onChange={() => selection.set(ids, !allSelected)}
                  className="align-middle"
                />
              </th>
            )}
            {[
              ...HEADERS.map(([key, label, width]) => [key, t(label, locale), width] as const),
              ...(showTime ? [["time" as SortKey, t("timeTitle", locale), "min-w-[8rem]"] as const] : []),
              ...fields.map((f) => [`field:${f.id}` as SortKey, f.name, "min-w-[8rem]"] as const),
            ].map(([key, label, width]) => {
              if (!key) {
                return (
                  <th key={label} scope="col" className={cn("px-3.5 py-1.5 font-medium text-sm text-ink-muted whitespace-nowrap", width)}>
                    {label}
                  </th>
                );
              }
              const active = sort.key === key;
              const Icon = !active ? ArrowUpDown : sort.direction === "ascending" ? ArrowUp : ArrowDown;
              return (
                <th
                  key={key}
                  scope="col"
                  aria-sort={active ? sort.direction : "none"}
                  className={cn("px-2 py-1.5 font-medium text-sm text-ink-muted whitespace-nowrap", width)}
                >
                  <button
                    type="button"
                    onClick={() => toggle(key)}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-control px-1.5 py-1 hover:bg-ink/5 hover:text-ink outline-none focus-visible:ring-2 focus-visible:ring-accent",
                      active && "text-ink"
                    )}
                  >
                    {label}
                    <Icon size={14} aria-hidden className={active ? "" : "opacity-60"} />
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ card, columnName }) => {
            const deadline = card.deadline ? relativeDeadline(card.deadline, locale) : null;
            return (
              <tr
                key={card.id}
                data-card-id={card.id}
                className={cn(
                  "border-b border-line last:border-b-0",
                  selection?.has(card.id) ? "bg-accent-soft" : "hover:bg-ink/[0.03]"
                )}
              >
                {selection && (
                  <td className="w-0 pl-3.5 pr-0 py-2 align-top">
                    <input
                      type="checkbox"
                      aria-label={t("listSelectCard", locale).replace("{title}", card.title)}
                      checked={selection.has(card.id)}
                      // The click carries Shift; onChange alone would not.
                      onClick={(e) => pick(card.id, e.shiftKey)}
                      onChange={() => {}}
                      className="mt-1"
                    />
                  </td>
                )}
                <td className="px-3.5 py-2 align-top">
                  <Link
                    href={`/tasks/${boardId}/cards/${card.id}`}
                    scroll={false}
                    onClick={(e) => onTitleClick(e, card.id)}
                    className="font-medium hover:underline rounded-control outline-none focus-visible:ring-2 focus-visible:ring-accent break-words"
                  >
                    {card.title}
                  </Link>
                  {card.blockedByCount > 0 && (
                    <span className="ml-2 inline-flex items-center gap-1 rounded-control px-1.5 py-px text-xs font-medium bg-danger/10 text-danger align-middle">
                      <Lock size={12} aria-hidden />
                      {t("cardBlocked", locale)}
                    </span>
                  )}
                </td>
                <td className="px-3.5 py-2 align-top text-ink-muted whitespace-nowrap">{columnName}</td>
                <td className="px-3.5 py-2 align-top">
                  {card.assignees.length > 0 && (
                    <span className="flex items-center gap-2">
                      <span className="flex -space-x-1.5 shrink-0" aria-hidden>
                        {card.assignees.slice(0, 3).map((u) => (
                          <Avatar key={u.id} src={u.avatarUrl} name={u.displayName ?? u.username} size={22} className="rounded-full ring-2 ring-surface" />
                        ))}
                      </span>
                      <span className="text-sm text-ink-muted truncate max-w-[12rem]">
                        {card.assignees.map((u) => u.displayName ?? u.username).join(", ")}
                      </span>
                    </span>
                  )}
                </td>
                <td className="px-3.5 py-2 align-top">
                  {card.tags.length > 0 && (
                    <span className="flex flex-wrap gap-1">
                      {card.tags.map((tag) => (
                        <TagChip key={tag.id} name={tag.name} color={tag.color} />
                      ))}
                    </span>
                  )}
                </td>
                <td
                  className={cn(
                    "px-3.5 py-2 align-top whitespace-nowrap text-sm",
                    card.priority === "critical" ? "text-danger font-medium" : card.priority === "high" ? "text-warning font-medium" : "text-ink-muted"
                  )}
                >
                  {priorityLabel(card.priority, locale)}
                </td>
                <td className="px-3.5 py-2 align-top whitespace-nowrap text-sm tabular-nums">
                  {deadline ? (
                    <span
                      title={formatDate(new Date(card.deadline!), locale)}
                      className={cn(
                        "inline-flex items-center gap-1",
                        deadline.tone === "late" ? "text-danger font-medium" : deadline.tone === "soon" ? "text-warning font-medium" : "text-ink-muted"
                      )}
                    >
                      <Clock size={14} aria-hidden />
                      {deadline.tone === "late" && <span className="sr-only">{t("cardOverdue", locale)}: </span>}
                      {deadline.label}
                    </span>
                  ) : (
                    <span className="sr-only">{t("cardNoDeadline", locale)}</span>
                  )}
                </td>
                <td className="px-3.5 py-2 align-top whitespace-nowrap text-sm tabular-nums">
                  {card.subtasksTotal > 0 && (
                    <span className={card.subtasksDone === card.subtasksTotal ? "text-success" : "text-ink-muted"}>
                      <span aria-hidden>
                        {card.subtasksDone}/{card.subtasksTotal}
                      </span>
                      <span className="sr-only">
                        {tn("cardSubtasksA11y", card.subtasksTotal, locale).replace("{done}", String(card.subtasksDone))}
                      </span>
                    </span>
                  )}
                </td>
                {showTime && <TimeCell time={card.time} locale={locale} />}
                {fields.map((f) => (
                  <td
                    key={f.id}
                    className={cn(
                      "px-3.5 py-2 align-top text-sm",
                      f.type === "text" ? "break-words max-w-[16rem]" : "whitespace-nowrap",
                      f.type === "number" && "tabular-nums text-right"
                    )}
                  >
                    {formatFieldValue(f, card.fields?.[f.id], locale)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
        {totals && totalText && (
          <tfoot>
            <tr className="border-t border-line" data-time-total>
              <th scope="row" colSpan={HEADERS.length + (selection ? 1 : 0)} className="px-3.5 py-2 font-medium text-sm text-left">
                {/* Stays in view when the table is scrolled sideways to the Time column. */}
                <span className="sticky left-3.5">{t("listTimeTotal", locale)}</span>
              </th>
              <td className="px-3.5 py-2 whitespace-nowrap text-sm font-medium tabular-nums">{totalText.text}</td>
              {fields.length > 0 && <td colSpan={fields.length} />}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
