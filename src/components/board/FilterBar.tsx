"use client";

import { useEffect, useRef } from "react";
import { Filter } from "lucide-react";
import { cn } from "@/lib/utils";
import { PRIORITIES, priorityLabel } from "@/lib/labels";
import { t, type Locale } from "@/lib/i18n";
import { EMPTY_FILTERS, isFieldFiltering, type Filters } from "@/lib/board-filters";
import { FIELD_FILTER_EMPTY, FIELD_FILTER_SET, type FieldDef } from "@/lib/custom-fields";
import SavedFilters from "./SavedFilters";
import type { SavedFilterDTO } from "./types";

export { EMPTY_FILTERS, type Filters } from "@/lib/board-filters";

export default function FilterBar({
  filters,
  setFilters,
  assigneeOptions,
  tagOptions,
  fieldOptions = [],
  filtering,
  visibleCount,
  locale,
  open,
  setOpen,
  boardId,
  savedFilters,
  canSaveFilters = true,
}: {
  filters: Filters;
  setFilters: (next: Filters) => void;
  assigneeOptions: { id: string; name: string }[];
  tagOptions: { id: string; name: string }[];
  /** The board's custom fields. */
  fieldOptions?: FieldDef[];
  filtering: boolean;
  visibleCount: number;
  locale: Locale;
  open: boolean;
  setOpen: (open: boolean) => void;
  boardId: string;
  savedFilters: SavedFilterDTO[];
  canSaveFilters?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onClick);
    return () => window.removeEventListener("mousedown", onClick);
  }, [open, setOpen]);

  const activeCount =
    (filters.query.trim() ? 1 : 0) +
    (filters.assigneeId ? 1 : 0) +
    (filters.tagId ? 1 : 0) +
    (filters.priority ? 1 : 0) +
    (filters.deadline ? 1 : 0) +
    (filters.mine ? 1 : 0) +
    (isFieldFiltering(filters) ? 1 : 0);
  const field = fieldOptions.find((f) => f.id === filters.fieldId);
  const special = filters.fieldValue === FIELD_FILTER_SET || filters.fieldValue === FIELD_FILTER_EMPTY;
  // Dropdowns and person fields pick a value from a list; text and links match what is typed.
  const choice = field?.type === "dropdown" || field?.type === "person";
  const contains = field?.type === "text" || field?.type === "link";

  const selectClass =
    "!py-1 !text-sm w-full rounded-control border border-line-strong bg-transparent";
  const fieldLabel = "block text-sm font-medium text-ink-muted mb-1";

  return (
    <div className="relative inline-block" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className={cn(
          "inline-flex items-center gap-2 rounded-control text-sm px-3 py-1.5 border transition",
          filtering
            ? "border-accent bg-accent-soft text-accent"
            : "border-line-strong text-ink-muted hover:text-ink hover:bg-ink/5"
        )}
      >
        <Filter size={16} aria-hidden />
        {t("filter", locale)}
        {activeCount > 0 && (
          <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-accent text-accent-fg text-xs font-semibold tabular-nums flex items-center justify-center">
            {activeCount}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute left-0 z-50 mt-2 w-72 max-h-[calc(100dvh-12rem)] overflow-y-auto bg-raised border border-line rounded-panel shadow-float p-3 space-y-3">
          <div>
            <input
              type="search"
              value={filters.query}
              onChange={(e) => setFilters({ ...filters, query: e.target.value })}
              placeholder={t("filterSearchPlaceholder", locale)}
              aria-label={t("filterSearchPlaceholder", locale)}
              autoFocus
              className="!py-1 !text-sm w-full"
            />
          </div>
          <div>
            <label className={fieldLabel} aria-hidden>{t("filterAssignee", locale)}</label>
            <select
              aria-label={t("filterAssignee", locale)}
              value={filters.assigneeId}
              onChange={(e) => setFilters({ ...filters, assigneeId: e.target.value, mine: false })}
              className={selectClass}
            >
              <option value="">{t("filterAll", locale)}</option>
              {assigneeOptions.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={fieldLabel} aria-hidden>{t("filterTag", locale)}</label>
            <select
              aria-label={t("filterTag", locale)}
              value={filters.tagId}
              onChange={(e) => setFilters({ ...filters, tagId: e.target.value })}
              className={selectClass}
            >
              <option value="">{t("filterAll", locale)}</option>
              {tagOptions.map((tg) => (
                <option key={tg.id} value={tg.id}>{tg.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={fieldLabel} aria-hidden>{t("filterPriority", locale)}</label>
            <select
              aria-label={t("filterPriority", locale)}
              value={filters.priority}
              onChange={(e) => setFilters({ ...filters, priority: e.target.value })}
              className={selectClass}
            >
              <option value="">{t("filterAll", locale)}</option>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>{priorityLabel(p, locale)}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={fieldLabel} aria-hidden>{t("filterDeadline", locale)}</label>
            <select
              aria-label={t("filterDeadline", locale)}
              value={filters.deadline}
              onChange={(e) => setFilters({ ...filters, deadline: e.target.value as Filters["deadline"] })}
              className={selectClass}
            >
              <option value="">{t("filterAll", locale)}</option>
              <option value="overdue">{t("cardOverdue", locale)}</option>
              <option value="has">{t("filterHasDeadline", locale)}</option>
              <option value="none">{t("cardNoDeadline", locale)}</option>
            </select>
          </div>
          {fieldOptions.length > 0 && (
            <div className="space-y-1.5">
              <label className={fieldLabel} aria-hidden>{t("filterField", locale)}</label>
              <select
                aria-label={t("filterField", locale)}
                value={field ? field.id : ""}
                onChange={(e) => setFilters({ ...filters, fieldId: e.target.value, fieldValue: "" })}
                className={selectClass}
              >
                <option value="">{t("filterAll", locale)}</option>
                {fieldOptions.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
              {field && (
                <select
                  aria-label={t("filterFieldValue", locale).replace("{name}", field.name)}
                  value={special || choice ? filters.fieldValue : ""}
                  onChange={(e) => setFilters({ ...filters, fieldValue: e.target.value })}
                  className={selectClass}
                >
                  <option value="">{t("filterAll", locale)}</option>
                  <option value={FIELD_FILTER_SET}>{t("filterFieldHasValue", locale)}</option>
                  <option value={FIELD_FILTER_EMPTY}>{t("filterFieldNoValue", locale)}</option>
                  {field.options.map((o) => (
                    <option key={o.id} value={o.id}>{o.name}</option>
                  ))}
                </select>
              )}
              {field && !choice && field.type !== "checkbox" && (
                <input
                  type={field.type === "date" ? "date" : field.type === "number" ? "number" : "search"}
                  step={field.type === "number" ? "any" : undefined}
                  value={special ? "" : filters.fieldValue}
                  onChange={(e) => setFilters({ ...filters, fieldValue: e.target.value })}
                  placeholder={t(contains ? "filterFieldContains" : "filterFieldEquals", locale)}
                  aria-label={t(contains ? "filterFieldContains" : "filterFieldEquals", locale)}
                  className="!py-1 !text-sm w-full"
                />
              )}
            </div>
          )}
          <button
            type="button"
            onClick={() => setFilters({ ...filters, mine: !filters.mine, assigneeId: "" })}
            aria-pressed={filters.mine}
            className={cn(
              "w-full rounded-control text-sm px-2.5 py-1.5 border transition",
              filters.mine
                ? "bg-accent text-accent-fg border-transparent"
                : "border-line-strong text-ink-muted hover:text-ink hover:bg-ink/5"
            )}
          >
            {t("filterAssignedToMe", locale)}
          </button>
          <SavedFilters
            boardId={boardId}
            saved={savedFilters}
            filters={filters}
            filtering={filtering}
            setFilters={setFilters}
            locale={locale}
            canSave={canSaveFilters}
          />
          {filtering && (
            <div className="flex items-center justify-between pt-1 border-t border-line">
              <span className="text-xs text-ink-muted tabular-nums">{visibleCount}</span>
              <button
                type="button"
                onClick={() => setFilters(EMPTY_FILTERS)}
                className="text-sm text-ink-muted hover:text-ink"
              >
                {t("filterClear", locale)}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
