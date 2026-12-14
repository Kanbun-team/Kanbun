"use client";

import { useId, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Eye, Upload } from "lucide-react";
import { t, type DictKey, type Locale } from "@/lib/i18n";
import { MAX_FIELDS_PER_BOARD, type FieldType } from "@/lib/custom-fields";
import type { JiraFieldAttr } from "@/lib/transfer/jira";
import { buttonClass } from "@/components/ui/button";
import { importErrorMessage, postImport, type ImportFailure } from "./import-errors";

interface Stats {
  columns: number;
  cards: number;
  comments: number;
  checklistItems: number;
  tags: number;
}


interface JiraFieldPlan {
  attr: JiraFieldAttr;
  cards: number;
  values: number;
  type: FieldType;
  compatible: FieldType[];
  newName: string;
  /** "new", "skip" or the id of a field of the board. */
  suggestion: string;
}

const ATTR_LABEL: Record<JiraFieldAttr, DictKey> = {
  issueType: "jiraFieldIssueType",
  epic: "jiraFieldEpic",
  sprint: "jiraFieldSprint",
  storyPoints: "jiraFieldStoryPoints",
  components: "jiraFieldComponents",
  fixVersions: "jiraFieldFixVersions",
};
const TYPE_LABEL: Record<FieldType, DictKey> = {
  text: "customFieldTypeText",
  number: "customFieldTypeNumber",
  date: "customFieldTypeDate",
  dropdown: "customFieldTypeDropdown",
};

interface JiraPreview {
  ok: true;
  preview: true;
  format: "xml" | "json";
  name: string;
  stats: Stats;
  columns: { name: string; cards: number; exists: boolean }[];
  fields: JiraFieldPlan[];
  boardFields: { id: string; name: string; type: FieldType }[];
  fieldRoom: number;
  unmatchedUsers: string[];
}

interface JiraDone {
  ok: true;
  board: { id: string; name: string };
  stats: Stats;
  unmatchedUsers: string[];
}

const fill = (s: string, values: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? String(values[k]) : m));

const contentType = (file: File) =>
  /\.xml$/i.test(file.name) || file.type.includes("xml") ? "application/xml" : "application/json";

// Jira import: choose a file and a target, preview the counts, then confirm.
// The server parses the file both times; nothing is written by the preview.
export default function JiraImportForm({
  locale,
  maxBytes,
  boards,
  defaultBoardId,
}: {
  locale: Locale;
  maxBytes: number;
  /** Boards the user may import into (owner or admin). */
  boards: { id: string; name: string }[];
  defaultBoardId?: string;
}) {
  const router = useRouter();
  const fileId = useId();
  const targetId = useId();
  const hintId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [target, setTarget] = useState(boards.some((b) => b.id === defaultBoardId) ? defaultBoardId! : "");
  const [preview, setPreview] = useState<JiraPreview | null>(null);
  const [fieldChoice, setFieldChoice] = useState<Record<string, string>>({});
  const [done, setDone] = useState<JiraDone | null>(null);
  const [error, setError] = useState<ImportFailure | null>(null);
  const [pending, startTransition] = useTransition();
  const maxMb = Math.round(maxBytes / 1024 / 1024);

  const reset = () => {
    setPreview(null);
    setDone(null);
    setError(null);
  };
  const url = (previewOnly: boolean) => {
    const params = new URLSearchParams();
    if (previewOnly) params.set("preview", "1");
    if (target) params.set("boardId", target);
    if (!previewOnly && preview && preview.fields.length > 0) params.set("fields", JSON.stringify(fieldChoice));
    const q = params.toString();
    return `/api/import/jira${q ? `?${q}` : ""}`;
  };

  function runPreview(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    reset();
    if (file.size > maxBytes) {
      setError({ ok: false, error: "tooLarge", maxMb });
      return;
    }
    startTransition(async () => {
      const res = await postImport<JiraPreview>(url(true), file, contentType(file));
      if (res.ok) {
        setPreview(res);
        setFieldChoice(Object.fromEntries((res.fields ?? []).map((f) => [f.attr, f.suggestion])));
      } else setError(res);
    });
  }

  function runImport() {
    if (!file) return;
    startTransition(async () => {
      const res = await postImport<JiraDone>(url(false), file, contentType(file));
      if (res.ok) {
        setPreview(null);
        setDone(res);
        router.refresh();
      } else setError(res);
    });
  }

  // The server checks the same; this only keeps a choice it would refuse from being sent.
  const chosen = preview ? preview.fields.map((f) => fieldChoice[f.attr] ?? f.suggestion) : [];
  const tooManyNew = !!preview && chosen.filter((c) => c === "new").length > preview.fieldRoom;
  const existingChosen = chosen.filter((c) => c !== "new" && c !== "skip");
  const sameTwice = new Set(existingChosen).size < existingChosen.length;

  return (
    <div className="space-y-4">
      <form onSubmit={runPreview} className="bg-surface border border-line rounded-panel p-4 space-y-3" aria-busy={pending || undefined}>
        <div className="space-y-1.5">
          <label htmlFor={fileId} className="block text-sm font-medium">
            {t("jiraFileLabel", locale)}
          </label>
          <input
            id={fileId}
            type="file"
            accept=".xml,.json,application/xml,text/xml,application/json"
            aria-describedby={hintId}
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              reset();
            }}
            className="block w-full text-sm"
          />
          <p id={hintId} className="text-xs text-ink-muted">
            {fill(t("jiraFileHint", locale), { mb: maxMb })}
          </p>
        </div>
        <div className="space-y-1.5">
          <label htmlFor={targetId} className="block text-sm font-medium">
            {t("jiraTargetLabel", locale)}
          </label>
          <select
            id={targetId}
            value={target}
            onChange={(e) => {
              setTarget(e.target.value);
              reset();
            }}
            className="w-full max-w-sm"
          >
            <option value="">{t("jiraTargetNew", locale)}</option>
            {boards.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" disabled={!file || pending} className={buttonClass("secondary", "md", "disabled:opacity-60")}>
          <Eye size={16} aria-hidden />
          {t("jiraPreviewButton", locale)}
        </button>
      </form>

      <div aria-live="polite" className="space-y-4">
        {error && (
          <div role="alert" className="border border-danger/40 bg-danger/5 rounded-panel p-4 space-y-2">
            <p className="font-medium text-danger">{importErrorMessage(error, locale)}</p>
            {error.issues && error.issues.length > 0 && (
              <ul className="text-sm text-ink-muted list-disc pl-5 break-words">
                {error.issues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {preview && (
          <section aria-labelledby={`${fileId}-preview`} className="bg-surface border border-line rounded-panel p-4 space-y-3">
            <h3 id={`${fileId}-preview`} className="font-medium">
              {fill(t(target ? "jiraPreviewInto" : "jiraPreviewNew", locale), { name: preview.name })}
            </h3>
            <p className="text-sm">{fill(t("jiraPreviewSummary", locale), { ...preview.stats })}</p>
            {preview.columns.length > 0 && (
              <div className="overflow-x-auto">
                <table className="text-sm w-full max-w-lg">
                  <caption className="sr-only">{t("jiraPreviewColumns", locale)}</caption>
                  <thead className="text-ink-muted">
                    <tr>
                      <th scope="col" className="text-left font-medium py-1 pr-4">{t("jiraPreviewColumnStatus", locale)}</th>
                      <th scope="col" className="text-right font-medium py-1 pr-4">{t("jiraPreviewColumnCards", locale)}</th>
                      <th scope="col" className="text-left font-medium py-1">{t("jiraPreviewColumnTarget", locale)}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.columns.map((c) => (
                      <tr key={c.name} className="border-t border-line">
                        <th scope="row" className="text-left font-normal py-1 pr-4">{c.name}</th>
                        <td className="text-right tabular-nums py-1 pr-4">{c.cards}</td>
                        <td className="py-1 text-ink-muted">
                          {t(c.exists ? "jiraPreviewColumnExisting" : "jiraPreviewColumnNew", locale)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {preview.fields.length > 0 && (
              <div className="space-y-1.5">
                <h4 id={`${fileId}-fields`} className="text-sm font-medium">
                  {t("jiraFieldsHeading", locale)}
                </h4>
                <p id={`${fileId}-fields-hint`} className="text-xs text-ink-muted">
                  {t("jiraFieldsHint", locale)}
                </p>
                <div className="overflow-x-auto">
                  <table className="text-sm w-full max-w-lg" aria-labelledby={`${fileId}-fields`}>
                    <thead className="text-ink-muted">
                      <tr>
                        <th scope="col" className="text-left font-medium py-1 pr-4">{t("jiraFieldsColumnJira", locale)}</th>
                        <th scope="col" className="text-right font-medium py-1 pr-4">{t("jiraPreviewColumnCards", locale)}</th>
                        <th scope="col" className="text-left font-medium py-1">{t("jiraPreviewColumnTarget", locale)}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.fields.map((f) => {
                        const selectId = `${fileId}-field-${f.attr}`;
                        return (
                          <tr key={f.attr} className="border-t border-line">
                            <th scope="row" className="text-left font-normal py-1 pr-4">
                              <label htmlFor={selectId}>{t(ATTR_LABEL[f.attr], locale)}</label>
                            </th>
                            <td className="text-right tabular-nums py-1 pr-4">{f.cards}</td>
                            <td className="py-1">
                              <select
                                id={selectId}
                                value={fieldChoice[f.attr] ?? f.suggestion}
                                aria-describedby={`${fileId}-fields-hint`}
                                disabled={pending}
                                onChange={(e) => setFieldChoice((c) => ({ ...c, [f.attr]: e.target.value }))}
                                className="w-full max-w-xs"
                              >
                                <option value="new">
                                  {fill(t("jiraFieldNew", locale), { name: f.newName, type: t(TYPE_LABEL[f.type], locale) })}
                                </option>
                                {preview.boardFields
                                  .filter((b) => f.compatible.includes(b.type))
                                  .map((b) => (
                                    <option key={b.id} value={b.id}>
                                      {fill(t("jiraFieldExisting", locale), { name: b.name, type: t(TYPE_LABEL[b.type], locale) })}
                                    </option>
                                  ))}
                                <option value="skip">{t("jiraFieldSkip", locale)}</option>
                              </select>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {tooManyNew && (
                  <p role="alert" className="text-sm text-danger">
                    {fill(t("jiraFieldsTooMany", locale), { max: MAX_FIELDS_PER_BOARD, room: preview.fieldRoom })}
                  </p>
                )}
                {sameTwice && (
                  <p role="alert" className="text-sm text-danger">
                    {t("jiraFieldsSameTwice", locale)}
                  </p>
                )}
              </div>
            )}
            {preview.unmatchedUsers.length > 0 && (
              <p className="text-sm text-ink-muted">
                {fill(t("jiraUnmatchedUsers", locale), { names: preview.unmatchedUsers.join(", ") })}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={runImport}
                disabled={pending || tooManyNew || sameTwice}
                className={buttonClass("primary", "md", "disabled:opacity-60")}>
                {pending ? (
                  <span className="w-3.5 h-3.5 rounded-full border-2 border-accent-fg/70 border-t-transparent animate-spin" aria-hidden />
                ) : (
                  <Upload size={16} aria-hidden />
                )}
                {pending ? t("importRunning", locale) : t("jiraConfirm", locale)}
              </button>
              <button type="button" onClick={reset} disabled={pending} className={buttonClass("ghost", "md")}>
                {t("cancel", locale)}
              </button>
            </div>
          </section>
        )}

        {done && (
          <div className="border border-success/40 bg-success/5 rounded-panel p-4 space-y-3">
            <p className="font-medium">{fill(t("jiraDone", locale), { name: done.board.name })}</p>
            <p className="text-sm text-ink-muted">{fill(t("importSummary", locale), { ...done.stats })}</p>
            {done.unmatchedUsers.length > 0 && (
              <p className="text-sm text-ink-muted">
                {fill(t("jiraUnmatchedUsers", locale), { names: done.unmatchedUsers.join(", ") })}
              </p>
            )}
            <Link href={`/tasks/${done.board.id}`} className={buttonClass("primary", "md")}>
              {fill(t("importOpenBoard", locale), { name: done.board.name })}
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
