"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Eye, LogIn, LogOut, Upload } from "lucide-react";
import { t, type Locale } from "@/lib/i18n";
import { MAX_FIELDS_PER_BOARD } from "@/lib/custom-fields";
import { buttonClass } from "@/components/ui/button";
import { importErrorMessage, postImport, type ImportFailure } from "./import-errors";

interface Stats {
  columns: number;
  cards: number;
  comments: number;
  checklistItems: number;
  tags: number;
}
interface PlankaBoard {
  id: string;
  name: string;
  project: string;
}
type Connected = { ok: true; pass: string; boards: PlankaBoard[]; version: string | null };
type NeedsCode = { ok: true; step: "totp"; pending: string; version: string | null };
interface PlankaPreview {
  ok: true;
  preview: true;
  name: string;
  stats: Stats;
  columns: { name: string; cards: number; exists: boolean }[];
  fields: { name: string; exists: boolean }[];
  skippedFields: string[];
  members: number;
  files: number;
  filesTooLarge: number;
  maxFileMb: number;
  unmatchedUsers: string[];
}
interface PlankaDone {
  ok: true;
  board: { id: string; name: string };
  stats: Stats;
  files: number;
  filesSkipped: number;
  unmatchedUsers: string[];
}

const fill = (s: string, values: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? String(values[k]) : m));

const post = <T,>(body: Record<string, unknown>) => postImport<T>("/api/import/planka", JSON.stringify(body), "application/json");

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

// PLANKA import (docs/IMPORT_PLANKA.md): sign in to the PLANKA instance, pick
// a board and a target, preview, then import. The browser only holds a
// sealed pass for the next step; the server stores nothing.
export default function PlankaImportForm({
  locale,
  boards,
  defaultBoardId,
}: {
  locale: Locale;
  /** Boards the user may import into (owner or admin). */
  boards: { id: string; name: string }[];
  defaultBoardId?: string;
}) {
  const router = useRouter();
  const uid = useId();
  const [url, setUrl] = useState("");
  const [method, setMethod] = useState<"password" | "apiKey">("password");
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState<NeedsCode | null>(null);
  const [connection, setConnection] = useState<(Connected & { host: string }) | null>(null);
  const [plankaBoard, setPlankaBoard] = useState("");
  const [target, setTarget] = useState(boards.some((b) => b.id === defaultBoardId) ? defaultBoardId! : "");
  const [preview, setPreview] = useState<PlankaPreview | null>(null);
  const [done, setDone] = useState<PlankaDone | null>(null);
  const [error, setError] = useState<ImportFailure | null>(null);
  const [busy, startTransition] = useTransition();
  const codeRef = useRef<HTMLInputElement>(null);
  const boardRef = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    if (pending) codeRef.current?.focus();
  }, [pending]);
  useEffect(() => {
    if (connection) boardRef.current?.focus();
  }, [connection]);

  const connected = (res: Connected) => {
    setPending(null);
    setCode("");
    setPassword("");
    setApiKey("");
    setConnection({ ...res, host: hostOf(url) });
    setPlankaBoard(res.boards[0]?.id ?? "");
  };

  function connect(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    startTransition(async () => {
      const res = await post<Connected | NeedsCode>(
        method === "apiKey" ? { action: "connect", url, apiKey } : { action: "connect", url, login, password }
      );
      if (!res.ok) return setError(res);
      if ("step" in res) setPending(res);
      else connected({ ...res, version: res.version });
    });
  }

  function sendCode(e: React.FormEvent) {
    e.preventDefault();
    if (!pending) return;
    setError(null);
    startTransition(async () => {
      const res = await post<Connected | NeedsCode>({ action: "totp", pending: pending.pending, code });
      if (!res.ok) return setError(res);
      if ("step" in res) setPending({ ...res, version: pending.version });
      else connected({ ...res, version: pending.version });
    });
  }

  function disconnect() {
    const pass = connection?.pass;
    setConnection(null);
    setPreview(null);
    setError(null);
    if (pass) void post({ action: "cancel", pass });
  }

  const request = (action: "preview" | "import") => ({
    action,
    pass: connection?.pass,
    board: plankaBoard,
    ...(target ? { boardId: target } : {}),
  });

  function runPreview(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setPreview(null);
    startTransition(async () => {
      const res = await post<PlankaPreview>(request("preview"));
      if (res.ok) setPreview(res);
      else {
        setError(res);
        if (res.error === "plankaPass") setConnection(null);
      }
    });
  }

  function runImport() {
    startTransition(async () => {
      const res = await post<PlankaDone>(request("import"));
      if (res.ok) {
        // The server signed out of PLANKA; the pass is spent.
        setPreview(null);
        setConnection(null);
        setDone(res);
        router.refresh();
      } else {
        setError(res);
        if (res.error === "plankaPass") setConnection(null);
      }
    });
  }

  const projects = connection ? Array.from(new Set(connection.boards.map((b) => b.project))) : [];
  const spinner = <span className="w-3.5 h-3.5 rounded-full border-2 border-accent-fg/70 border-t-transparent animate-spin" aria-hidden />;

  return (
    <div className="space-y-4">
      {!connection && !pending && (
        <form onSubmit={connect} className="bg-surface border border-line rounded-panel p-4 space-y-3" aria-busy={busy || undefined}>
          <div className="space-y-1.5">
            <label htmlFor={`${uid}-url`} className="block text-sm font-medium">
              {t("plankaUrlLabel", locale)}
            </label>
            <input
              id={`${uid}-url`}
              type="url"
              inputMode="url"
              autoComplete="url"
              required
              placeholder="https://planka.example.com"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              aria-describedby={`${uid}-url-hint`}
              className="w-full max-w-md"
            />
            <p id={`${uid}-url-hint`} className="text-xs text-ink-muted">
              {t("plankaUrlHint", locale)}
            </p>
          </div>
          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium">{t("plankaMethodLabel", locale)}</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {(["password", "apiKey"] as const).map((m) => (
                <label key={m} className="inline-flex items-center gap-2">
                  <input type="radio" name={`${uid}-method`} value={m} checked={method === m} onChange={() => setMethod(m)} />
                  {t(m === "password" ? "plankaMethodPassword" : "plankaMethodApiKey", locale)}
                </label>
              ))}
            </div>
          </fieldset>
          {method === "password" ? (
            <div className="grid gap-3 sm:grid-cols-2 max-w-md">
              <div className="space-y-1.5">
                <label htmlFor={`${uid}-login`} className="block text-sm font-medium">
                  {t("plankaLoginLabel", locale)}
                </label>
                <input id={`${uid}-login`} required autoComplete="off" value={login} onChange={(e) => setLogin(e.target.value)} className="w-full" />
              </div>
              <div className="space-y-1.5">
                <label htmlFor={`${uid}-password`} className="block text-sm font-medium">
                  {t("plankaPasswordLabel", locale)}
                </label>
                <input
                  id={`${uid}-password`}
                  type="password"
                  required
                  autoComplete="off"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <label htmlFor={`${uid}-key`} className="block text-sm font-medium">
                {t("plankaApiKeyLabel", locale)}
              </label>
              <input
                id={`${uid}-key`}
                type="password"
                required
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                aria-describedby={`${uid}-key-hint`}
                className="w-full max-w-md"
              />
              <p id={`${uid}-key-hint`} className="text-xs text-ink-muted">
                {t("plankaApiKeyHint", locale)}
              </p>
            </div>
          )}
          <p className="text-xs text-ink-muted max-w-prose">{t("plankaAccessNote", locale)}</p>
          <button type="submit" disabled={busy} className={buttonClass("secondary", "md", "disabled:opacity-60")}>
            {busy ? spinner : <LogIn size={16} aria-hidden />}
            {t("plankaConnect", locale)}
          </button>
        </form>
      )}

      {pending && (
        <form onSubmit={sendCode} className="bg-surface border border-line rounded-panel p-4 space-y-3" aria-busy={busy || undefined}>
          <div className="space-y-1.5">
            <label htmlFor={`${uid}-code`} className="block text-sm font-medium">
              {t("plankaTotpLabel", locale)}
            </label>
            <input
              ref={codeRef}
              id={`${uid}-code`}
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={16}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              aria-describedby={`${uid}-code-hint`}
              className="w-40"
            />
            <p id={`${uid}-code-hint`} className="text-xs text-ink-muted">
              {t("plankaTotpHint", locale)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy} className={buttonClass("secondary", "md", "disabled:opacity-60")}>
              {busy ? spinner : <LogIn size={16} aria-hidden />}
              {t("plankaTotpConfirm", locale)}
            </button>
            <button type="button" onClick={() => setPending(null)} disabled={busy} className={buttonClass("ghost", "md")}>
              {t("cancel", locale)}
            </button>
          </div>
        </form>
      )}

      {connection && (
        <form onSubmit={runPreview} className="bg-surface border border-line rounded-panel p-4 space-y-3" aria-busy={busy || undefined}>
          <p className="text-sm">
            {fill(t(connection.version ? "plankaConnected" : "plankaConnectedNoVersion", locale), {
              host: connection.host,
              version: connection.version ?? "",
            })}
          </p>
          {connection.boards.length === 0 ? (
            <p className="text-sm text-ink-muted">{t("plankaNoBoards", locale)}</p>
          ) : (
            <>
              <div className="space-y-1.5">
                <label htmlFor={`${uid}-board`} className="block text-sm font-medium">
                  {t("plankaBoardLabel", locale)}
                </label>
                <select
                  ref={boardRef}
                  id={`${uid}-board`}
                  value={plankaBoard}
                  onChange={(e) => {
                    setPlankaBoard(e.target.value);
                    setPreview(null);
                  }}
                  className="w-full max-w-sm"
                >
                  {projects.map((p) => (
                    <optgroup key={p} label={p || "-"}>
                      {connection.boards
                        .filter((b) => b.project === p)
                        .map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name || "-"}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor={`${uid}-target`} className="block text-sm font-medium">
                  {t("jiraTargetLabel", locale)}
                </label>
                <select
                  id={`${uid}-target`}
                  value={target}
                  onChange={(e) => {
                    setTarget(e.target.value);
                    setPreview(null);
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
            </>
          )}
          <div className="flex flex-wrap gap-2">
            {connection.boards.length > 0 && (
              <button type="submit" disabled={busy || !plankaBoard} className={buttonClass("secondary", "md", "disabled:opacity-60")}>
                {busy && !preview ? spinner : <Eye size={16} aria-hidden />}
                {t("jiraPreviewButton", locale)}
              </button>
            )}
            <button type="button" onClick={disconnect} disabled={busy} className={buttonClass("ghost", "md")}>
              <LogOut size={16} aria-hidden />
              {t("plankaDisconnect", locale)}
            </button>
          </div>
        </form>
      )}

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
          <section aria-labelledby={`${uid}-preview`} className="bg-surface border border-line rounded-panel p-4 space-y-3">
            <h3 id={`${uid}-preview`} className="font-medium">
              {fill(t(target ? "jiraPreviewInto" : "jiraPreviewNew", locale), { name: preview.name })}
            </h3>
            <p className="text-sm">{fill(t("jiraPreviewSummary", locale), { ...preview.stats })}</p>
            {preview.columns.length > 0 && (
              <div className="overflow-x-auto">
                <table className="text-sm w-full max-w-lg">
                  <caption className="sr-only">{t("jiraPreviewColumns", locale)}</caption>
                  <thead className="text-ink-muted">
                    <tr>
                      <th scope="col" className="text-left font-medium py-1 pr-4">{t("plankaPreviewColumnList", locale)}</th>
                      <th scope="col" className="text-right font-medium py-1 pr-4">{t("jiraPreviewColumnCards", locale)}</th>
                      <th scope="col" className="text-left font-medium py-1">{t("jiraPreviewColumnTarget", locale)}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.columns.map((c, i) => (
                      <tr key={`${c.name}-${i}`} className="border-t border-line">
                        <th scope="row" className="text-left font-normal py-1 pr-4">{c.name}</th>
                        <td className="text-right tabular-nums py-1 pr-4">{c.cards}</td>
                        <td className="py-1 text-ink-muted">{t(c.exists ? "jiraPreviewColumnExisting" : "jiraPreviewColumnNew", locale)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {preview.fields.length > 0 && (
              <p className="text-sm">{fill(t("plankaFields", locale), { names: preview.fields.map((f) => f.name).join(", ") })}</p>
            )}
            {preview.skippedFields.length > 0 && (
              <p className="text-sm text-danger">
                {fill(t("plankaFieldsSkipped", locale), { max: MAX_FIELDS_PER_BOARD, names: preview.skippedFields.join(", ") })}
              </p>
            )}
            {preview.members > 0 && <p className="text-sm text-ink-muted">{fill(t("plankaMembers", locale), { count: preview.members })}</p>}
            {preview.files > 0 && <p className="text-sm text-ink-muted">{fill(t("importFilesToAttach", locale), { count: preview.files })}</p>}
            {preview.filesTooLarge > 0 && (
              <p className="text-sm text-ink-muted">
                {fill(t("importFilesTooLarge", locale), { count: preview.filesTooLarge, mb: preview.maxFileMb })}
              </p>
            )}
            {preview.unmatchedUsers.length > 0 && (
              <p className="text-sm text-ink-muted">{fill(t("plankaUnmatchedUsers", locale), { names: preview.unmatchedUsers.join(", ") })}</p>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={runImport} disabled={busy} className={buttonClass("primary", "md", "disabled:opacity-60")}>
                {busy ? spinner : <Upload size={16} aria-hidden />}
                {busy ? t("importRunning", locale) : t("jiraConfirm", locale)}
              </button>
              <button type="button" onClick={() => setPreview(null)} disabled={busy} className={buttonClass("ghost", "md")}>
                {t("cancel", locale)}
              </button>
            </div>
          </section>
        )}

        {done && (
          <div className="border border-success/40 bg-success/5 rounded-panel p-4 space-y-3">
            <p className="font-medium">{fill(t("plankaDone", locale), { name: done.board.name })}</p>
            <p className="text-sm text-ink-muted">{fill(t("importSummary", locale), { ...done.stats })}</p>
            {done.files + done.filesSkipped > 0 && (
              <p className="text-sm text-ink-muted">{fill(t("importDoneFiles", locale), { count: done.files, skipped: done.filesSkipped })}</p>
            )}
            {done.unmatchedUsers.length > 0 && (
              <p className="text-sm text-ink-muted">{fill(t("plankaUnmatchedUsers", locale), { names: done.unmatchedUsers.join(", ") })}</p>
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
