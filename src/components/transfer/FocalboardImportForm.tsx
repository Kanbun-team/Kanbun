"use client";

import { useId, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Eye, Upload } from "lucide-react";
import { fieldTypeLabel } from "@/lib/labels";
import { t, type Locale } from "@/lib/i18n";
import { MAX_FIELDS_PER_BOARD, type FieldType } from "@/lib/custom-fields";
import { buttonClass } from "@/components/ui/button";
import { importErrorMessage, postImport, type ImportFailure } from "./import-errors";

interface Stats {
  columns: number;
  cards: number;
  comments: number;
  checklistItems: number;
  tags: number;
}

interface FocalboardPreview {
  ok: true;
  preview: true;
  name: string;
  boards: { id: string; title: string; cards: number }[];
  board: string;
  stats: Stats;
  columns: { name: string; cards: number; exists: boolean }[];
  fields: { name: string; type: FieldType; exists: boolean }[];
  skippedFields: string[];
  skippedProperties: string[];
  templates: number;
  files: number;
  filesTooLarge: number;
  filesMissing: number;
  maxFileMb: number;
}

interface FocalboardDone {
  ok: true;
  board: { id: string; name: string };
  stats: Stats;
  files: number;
  filesSkipped: number;
}

const fill = (s: string, values: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? String(values[k]) : m));

// Focalboard import (docs/IMPORT_FOCALBOARD.md): choose a .boardarchive and a
// target, preview the counts, then confirm. An archive with several boards
// shows a choice of board in the preview. The server reads the archive both
// times; nothing is written by the preview.
export default function FocalboardImportForm({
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
  const sourceId = useId();
  const hintId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [target, setTarget] = useState(boards.some((b) => b.id === defaultBoardId) ? defaultBoardId! : "");
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<FocalboardPreview | null>(null);
  const [done, setDone] = useState<FocalboardDone | null>(null);
  const [error, setError] = useState<ImportFailure | null>(null);
  const [pending, startTransition] = useTransition();
  const maxMb = Math.round(maxBytes / 1024 / 1024);

  const reset = () => {
    setPreview(null);
    setDone(null);
    setError(null);
  };
  const url = (previewOnly: boolean, board: string) => {
    const params = new URLSearchParams();
    if (previewOnly) params.set("preview", "1");
    if (board) params.set("board", board);
    if (target) params.set("boardId", target);
    const q = params.toString();
    return `/api/import/focalboard${q ? `?${q}` : ""}`;
  };

  function loadPreview(board: string) {
    if (!file) return;
    reset();
    if (file.size > maxBytes) {
      setError({ ok: false, error: "tooLarge", maxMb });
      return;
    }
    startTransition(async () => {
      const res = await postImport<FocalboardPreview>(url(true, board), file, "application/zip");
      if (res.ok) {
        setPreview(res);
        setSource(res.board);
      } else setError(res);
    });
  }

  function runPreview(e: React.FormEvent) {
    e.preventDefault();
    loadPreview(source);
  }

  function runImport() {
    if (!file || !preview) return;
    startTransition(async () => {
      const res = await postImport<FocalboardDone>(url(false, preview.board), file, "application/zip");
      if (res.ok) {
        setPreview(null);
        setDone(res);
        router.refresh();
      } else setError(res);
    });
  }

  return (
    <div className="space-y-4">
      <form onSubmit={runPreview} className="bg-surface border border-line rounded-panel p-4 space-y-3" aria-busy={pending || undefined}>
        <div className="space-y-1.5">
          <label htmlFor={fileId} className="block text-sm font-medium">
            {t("focalboardFileLabel", locale)}
          </label>
          <input
            id={fileId}
            type="file"
            accept=".boardarchive,.zip,application/zip"
            aria-describedby={hintId}
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setSource("");
              reset();
            }}
            className="block w-full text-sm"
          />
          <p id={hintId} className="text-xs text-ink-muted">
            {fill(t("focalboardFileHint", locale), { mb: maxMb })}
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
            {preview.boards.length > 1 && (
              <div className="space-y-1.5">
                <label htmlFor={sourceId} className="block text-sm font-medium">
                  {t("focalboardBoardLabel", locale)}
                </label>
                <select
                  id={sourceId}
                  value={preview.board}
                  disabled={pending}
                  onChange={(e) => loadPreview(e.target.value)}
                  className="w-full max-w-sm"
                >
                  {preview.boards.map((b) => (
                    <option key={b.id} value={b.id}>
                      {fill(t("focalboardBoardOption", locale), { name: b.title, count: b.cards })}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <p className="text-sm">{fill(t("jiraPreviewSummary", locale), { ...preview.stats })}</p>
            {preview.columns.length > 0 && (
              <div className="overflow-x-auto">
                <table className="text-sm w-full max-w-lg">
                  <caption className="sr-only">{t("jiraPreviewColumns", locale)}</caption>
                  <thead className="text-ink-muted">
                    <tr>
                      <th scope="col" className="text-left font-medium py-1 pr-4">{t("focalboardPreviewColumn", locale)}</th>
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
              <p className="text-sm text-ink-muted">
                {fill(t("focalboardFields", locale), {
                  names: preview.fields.map((f) => `${f.name} (${fieldTypeLabel(f.type, locale)})`).join(", "),
                })}
              </p>
            )}
            {preview.skippedFields.length > 0 && (
              <p className="text-sm text-warning">
                {fill(t("plankaFieldsSkipped", locale), { max: MAX_FIELDS_PER_BOARD, names: preview.skippedFields.join(", ") })}
              </p>
            )}
            {preview.skippedProperties.length > 0 && (
              <p className="text-sm text-ink-muted">
                {fill(t("focalboardSkippedProperties", locale), { names: preview.skippedProperties.join(", ") })}
              </p>
            )}
            {preview.templates > 0 && (
              <p className="text-sm text-ink-muted">{fill(t("focalboardTemplates", locale), { count: preview.templates })}</p>
            )}
            {preview.files > 0 && <p className="text-sm text-ink-muted">{fill(t("focalboardFiles", locale), { count: preview.files })}</p>}
            {preview.filesTooLarge > 0 && (
              <p className="text-sm text-warning">
                {fill(t("focalboardFilesTooLarge", locale), { count: preview.filesTooLarge, mb: preview.maxFileMb })}
              </p>
            )}
            {preview.filesMissing > 0 && (
              <p className="text-sm text-ink-muted">{fill(t("focalboardFilesMissing", locale), { count: preview.filesMissing })}</p>
            )}
            <p className="text-sm text-ink-muted">{t("focalboardPeople", locale)}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={runImport} disabled={pending} className={buttonClass("primary", "md", "disabled:opacity-60")}>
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
            <p className="font-medium">{fill(t("focalboardDone", locale), { name: done.board.name })}</p>
            <p className="text-sm text-ink-muted">{fill(t("importSummary", locale), { ...done.stats })}</p>
            {done.files + done.filesSkipped > 0 && (
              <p className="text-sm text-ink-muted">{fill(t("focalboardDoneFiles", locale), { count: done.files, skipped: done.filesSkipped })}</p>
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
