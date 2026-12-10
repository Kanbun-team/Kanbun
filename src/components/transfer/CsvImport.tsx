"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Upload } from "lucide-react";
import { t, tn, type DictKey, type Locale } from "@/lib/i18n";
import { priorityLabel } from "@/lib/labels";
import { formatDuration } from "@/lib/time-tracking";
import { detectDelimiter, parseCsv, type Delimiter } from "@/lib/csv";
import { FIELD_TYPES, MAX_FIELDS_PER_BOARD, type FieldDef, type FieldType } from "@/lib/custom-fields";
import {
  CSV_FIELDS,
  guessFieldColumns,
  guessMapping,
  planCsvImport,
  type CsvField,
  type CsvFieldColumn,
  type CsvIssue,
  type CsvMapping,
  type SkippedFieldColumn,
} from "@/lib/transfer/csv-import";
import { buttonClass } from "@/components/ui/button";
import { useUi } from "@/components/ui/UiProvider";
import { importErrorMessage, postImport, type ImportFailure } from "./import-errors";

interface Props {
  boardId: string;
  columns: string[];
  tags: string[];
  members: string[];
  /** The board's custom fields, in board order. */
  fields: FieldDef[];
  maxBytes: number;
  locale: Locale;
}

interface Loaded {
  name: string;
  text: string;
  delimiter: Delimiter;
  mapping: CsvMapping;
  /** CSV columns read into custom fields. */
  fieldColumns: CsvFieldColumn[];
}

const TYPE_KEYS: Record<FieldType, DictKey> = {
  text: "customFieldTypeText",
  number: "customFieldTypeNumber",
  date: "customFieldTypeDate",
  dropdown: "customFieldTypeDropdown",
};

const SKIP_KEYS: Record<SkippedFieldColumn["reason"], DictKey> = {
  limit: "csvFieldSkippedLimit",
  duplicate: "csvFieldSkippedDuplicate",
  noName: "csvFieldSkippedNoName",
  nameTaken: "csvFieldSkippedNameTaken",
  noOptions: "csvFieldSkippedNoOptions",
};

/** A field column as the value of its select: "", "field:<id>" or "new:<type>". */
function fieldChoice(fc: CsvFieldColumn | undefined): string {
  if (!fc) return "";
  return fc.fieldId ? `field:${fc.fieldId}` : fc.type ? `new:${fc.type}` : "";
}

const FIELD_KEYS: Record<CsvField, DictKey> = {
  title: "csvFieldTitle",
  description: "csvFieldDescription",
  column: "csvFieldColumn",
  priority: "csvFieldPriority",
  deadline: "csvFieldDeadline",
  tags: "csvFieldTags",
  assignees: "csvFieldAssignees",
  archived: "csvFieldArchived",
  estimate: "csvFieldEstimate",
  spent: "csvFieldSpent",
};

const PREVIEW_ROWS = 5;
const fill = (s: string, values: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? String(values[k]) : m));

function issueText(issue: CsvIssue, locale: Locale): string {
  const key = ({
    missingTitle: "csvIssueMissingTitle",
    badPriority: "csvIssueBadPriority",
    badDeadline: "csvIssueBadDeadline",
    unknownUser: "csvIssueUnknownUser",
    badDuration: "csvIssueBadDuration",
    badFieldValue: "csvIssueBadFieldValue",
    unknownOption: "csvIssueUnknownOption",
  } as const)[issue.kind];
  return fill(t(key, locale), {
    line: issue.line,
    value: "value" in issue ? issue.value : "",
    field: "field" in issue ? issue.field : "",
  });
}

// CSV import with a preview: pick a file, check how its headers map onto card
// fields, see the first rows and every problem, then import.
export default function CsvImport({ boardId, columns, tags, members, fields, maxBytes, locale }: Props) {
  const ui = useUi();
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const fileId = useId();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<ImportFailure | null>(null);
  const [pending, startTransition] = useTransition();
  const maxMb = Math.round(maxBytes / 1024 / 1024);

  async function onFile(file: File | undefined) {
    setError(null);
    setLoaded(null);
    if (!file) return;
    if (file.size > maxBytes) {
      setError({ ok: false, error: "tooLarge", maxMb });
      return;
    }
    const text = await file.text();
    const delimiter = detectDelimiter(text.replace(/^﻿/, ""));
    const [headers = []] = parseCsv(text, delimiter);
    if (headers.length === 0) {
      setError({ ok: false, error: "empty" });
      return;
    }
    setLoaded({ name: file.name, text, delimiter, ...guess(text, delimiter) });
  }

  /** The guessed card and custom field mapping for a file read with `delimiter`. */
  function guess(text: string, delimiter: Delimiter) {
    const [h = [], ...data] = parseCsv(text, delimiter);
    const mapping = guessMapping(
      h,
      fields.map((f) => f.name)
    );
    return { mapping, fieldColumns: guessFieldColumns(h, data, mapping, fields) };
  }

  const rows = loaded ? parseCsv(loaded.text, loaded.delimiter) : [];
  const headers = rows[0] ?? [];
  const dataRows = rows.slice(1);
  const plan = loaded
    ? planCsvImport(dataRows, loaded.mapping, { columns, tags, members, fields }, { headers, columns: loaded.fieldColumns })
    : null;
  const mappedColumns = new Set(Object.values(loaded?.mapping ?? {}).filter((i): i is number => i !== null));
  /** CSV columns that are not card details: each can fill a custom field. */
  const otherColumns = headers.map((_, i) => i).filter((i) => !mappedColumns.has(i));

  function setFieldColumn(column: number, choice: string) {
    if (!loaded) return;
    const rest = loaded.fieldColumns.filter((fc) => fc.column !== column);
    let next: CsvFieldColumn | null = null;
    if (choice.startsWith("field:")) next = { column, fieldId: choice.slice(6), type: null };
    else if (choice.startsWith("new:")) next = { column, fieldId: null, type: choice.slice(4) as FieldType };
    setLoaded({ ...loaded, fieldColumns: next ? [...rest, next].sort((a, b) => a.column - b.column) : rest });
  }
  const problems = plan ? [...plan.errors, ...plan.warnings].sort((a, b) => a.line - b.line) : [];

  function reset() {
    setLoaded(null);
    setError(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  function runImport() {
    if (!loaded) return;
    startTransition(async () => {
      const res = await postImport<{ ok: true; cards: number }>(
        `/api/import/csv?boardId=${encodeURIComponent(boardId)}`,
        JSON.stringify({
          csv: loaded.text,
          delimiter: loaded.delimiter,
          mapping: loaded.mapping,
          // Columns now used for card details are not read into fields too.
          fields: loaded.fieldColumns.filter((fc) => !mappedColumns.has(fc.column)),
        }),
        "application/json"
      );
      if (!res.ok) {
        setError(res);
        return;
      }
      ui.toast({ message: tn("csvImported", res.cards, locale) });
      reset();
      router.refresh();
    });
  }

  const th = "px-2 py-1.5 font-medium text-left whitespace-nowrap";
  const td = "px-2 py-1.5 align-top";

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <label htmlFor={fileId} className="block text-sm text-ink-muted">
          {t("csvFileLabel", locale)}
        </label>
        <input
          ref={fileRef}
          id={fileId}
          type="file"
          accept=".csv,text/csv,text/plain"
          onChange={(e) => void onFile(e.target.files?.[0])}
          className="block w-full text-sm"
        />
        <p className="text-xs text-ink-muted">{fill(t("csvFileHint", locale), { mb: maxMb })}</p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-danger font-medium">
          {importErrorMessage(error, locale)}
        </p>
      )}

      {loaded && plan && (
        <div className="space-y-4 border-t border-line pt-3">
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold">{t("csvMapping", locale)}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="block">
                <span className="text-sm text-ink-muted">{t("csvDelimiter", locale)}</span>
                <select
                  value={loaded.delimiter}
                  onChange={(e) => {
                    const delimiter = e.target.value as Delimiter;
                    setLoaded({ ...loaded, delimiter, ...guess(loaded.text, delimiter) });
                  }}
                >
                  <option value=",">{t("csvDelimiterComma", locale)}</option>
                  <option value=";">{t("csvDelimiterSemicolon", locale)}</option>
                  <option value={"\t"}>{t("csvDelimiterTab", locale)}</option>
                </select>
              </label>
              {CSV_FIELDS.map((field) => (
                <label key={field} className="block">
                  <span className="text-sm text-ink-muted">
                    {t(FIELD_KEYS[field], locale)}
                    {field === "title" && ` (${t("csvRequired", locale)})`}
                  </span>
                  <select
                    value={loaded.mapping[field] ?? ""}
                    onChange={(e) =>
                      setLoaded({
                        ...loaded,
                        mapping: { ...loaded.mapping, [field]: e.target.value === "" ? null : Number(e.target.value) },
                      })
                    }
                  >
                    <option value="">{t("csvNotImported", locale)}</option>
                    {headers.map((h, i) => (
                      <option key={i} value={i}>
                        {h || fill(t("csvColumnN", locale), { n: i + 1 })}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </fieldset>

          {otherColumns.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-semibold">{t("csvCustomFields", locale)}</legend>
              <p className="text-xs text-ink-muted">{t("csvCustomFieldsHint", locale)}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {otherColumns.map((i) => (
                  <label key={i} className="block">
                    <span className="text-sm text-ink-muted">{headers[i] || fill(t("csvColumnN", locale), { n: i + 1 })}</span>
                    <select
                      value={fieldChoice(loaded.fieldColumns.find((fc) => fc.column === i))}
                      onChange={(e) => setFieldColumn(i, e.target.value)}
                    >
                      <option value="">{t("csvNotImported", locale)}</option>
                      {fields.length > 0 && (
                        <optgroup label={t("csvExistingFields", locale)}>
                          {fields.map((f) => (
                            <option key={f.id} value={`field:${f.id}`}>
                              {f.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {FIELD_TYPES.map((type) => (
                        <option key={type} value={`new:${type}`}>
                          {fill(t("csvNewFieldOfType", locale), { type: t(TYPE_KEYS[type], locale) })}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <section aria-labelledby={`${fileId}-preview`} className="space-y-2">
            <h3 id={`${fileId}-preview`} className="text-sm font-semibold">
              {t("csvPreview", locale)}
            </h3>
            <p className="text-sm" aria-live="polite">
              {fill(t("csvPlanSummary", locale), {
                cards: plan.cards.length,
                skipped: plan.errors.length,
                warnings: plan.warnings.length,
              })}
            </p>
            {plan.tooManyRows && <p className="text-sm text-danger">{importErrorMessage({ error: "tooManyRows", max: 5000 }, locale)}</p>}
            {(plan.newColumns.length > 0 || plan.newTags.length > 0 || plan.newFields.length > 0) && (
              <p className="text-sm text-ink-muted">
                {plan.newColumns.length > 0 && fill(t("csvNewColumns", locale), { names: plan.newColumns.join(", ") })}{" "}
                {plan.newTags.length > 0 && fill(t("csvNewTags", locale), { names: plan.newTags.join(", ") })}{" "}
                {plan.newFields.length > 0 && fill(t("csvNewFields", locale), { names: plan.newFields.join(", ") })}
              </p>
            )}
            {plan.skippedFields.length > 0 && (
              <ul className="text-sm text-ink-muted list-disc pl-5 space-y-0.5">
                {plan.skippedFields.map((f) => (
                  <li key={f.column}>
                    {fill(t(SKIP_KEYS[f.reason], locale), { name: f.name, n: f.column + 1, max: MAX_FIELDS_PER_BOARD })}
                  </li>
                ))}
              </ul>
            )}
            {plan.cards.length > 0 && (
              <div className="overflow-x-auto border border-line rounded-card">
                <table className="w-full text-sm">
                  <caption className="sr-only">{t("csvPreview", locale)}</caption>
                  <thead className="bg-paper text-ink-muted">
                    <tr>
                      <th scope="col" className={th}>{t("csvLine", locale)}</th>
                      <th scope="col" className={th}>{t("csvFieldTitle", locale)}</th>
                      <th scope="col" className={th}>{t("csvFieldColumn", locale)}</th>
                      <th scope="col" className={th}>{t("csvFieldPriority", locale)}</th>
                      <th scope="col" className={th}>{t("csvFieldDeadline", locale)}</th>
                      <th scope="col" className={th}>{t("csvFieldTags", locale)}</th>
                      <th scope="col" className={th}>{t("csvFieldAssignees", locale)}</th>
                      {loaded.mapping.estimate !== null && <th scope="col" className={th}>{t("timeEstimate", locale)}</th>}
                      {loaded.mapping.spent !== null && <th scope="col" className={th}>{t("timeSpent", locale)}</th>}
                      {plan.fields.map((f) => (
                        <th key={f.key} scope="col" className={th}>
                          {f.name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {plan.cards.slice(0, PREVIEW_ROWS).map((c) => (
                      <tr key={c.line}>
                        <td className={`${td} tabular-nums text-ink-muted`}>{c.line}</td>
                        <td className={`${td} min-w-40`}>{c.title}</td>
                        <td className={td}>{c.column}</td>
                        <td className={td}>{priorityLabel(c.priority, locale)}</td>
                        <td className={`${td} tabular-nums whitespace-nowrap`}>{c.deadline ?? ""}</td>
                        <td className={td}>{c.tags.join(", ")}</td>
                        <td className={td}>{c.assignees.join(", ")}</td>
                        {loaded.mapping.estimate !== null && (
                          <td className={`${td} tabular-nums whitespace-nowrap`}>
                            {c.estimateMinutes ? formatDuration(c.estimateMinutes, locale) : ""}
                          </td>
                        )}
                        {loaded.mapping.spent !== null && (
                          <td className={`${td} tabular-nums whitespace-nowrap`}>
                            {c.spentMinutes ? formatDuration(c.spentMinutes, locale) : ""}
                          </td>
                        )}
                        {plan.fields.map((f) => (
                          <td key={f.key} className={td}>
                            {c.fields[f.key] ?? ""}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {problems.length > 0 && (
              <details className="text-sm" open={problems.length <= 5}>
                <summary className="cursor-pointer min-h-6">
                  {fill(t("csvProblems", locale), { count: problems.length })}
                </summary>
                <ul className="mt-1 list-disc pl-5 space-y-0.5">
                  {problems.slice(0, 50).map((p, i) => (
                    <li key={i} className={plan.errors.includes(p) ? "text-danger" : "text-ink-muted"}>
                      {issueText(p, locale)}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={runImport}
              disabled={pending || plan.cards.length === 0 || plan.tooManyRows || loaded.mapping.title === null}
              className={buttonClass("primary", "md", "disabled:opacity-60")}
            >
              <Upload size={16} aria-hidden />
              {tn("csvImportCards", plan.cards.length, locale)}
            </button>
            <button type="button" onClick={reset} className={buttonClass("ghost", "md")}>
              {t("cancel", locale)}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
