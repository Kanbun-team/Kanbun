import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Archive, CalendarClock, Download, Upload } from "lucide-react";
import { requirePageUser } from "@/auth";
import { getLocale } from "@/lib/get-locale";
import { t, tn, type DictKey, type Locale } from "@/lib/i18n";
import ActionForm from "@/components/ui/ActionForm";
import RelativeTime from "@/components/ui/RelativeTime";
import { buttonClass } from "@/components/ui/button";
import { isSqliteUrl } from "@/server/backup";
import { attachmentStorage } from "@/server/attachment-storage";
import { runScheduledBackupNowAction } from "@/server/backup-actions";
import {
  lastScheduledBackupRuns,
  scheduledBackupConfig,
  type BackupConfigProblem,
  type BackupRunRecord,
} from "@/server/jobs/scheduled-backup";
import { titleMetadata } from "@/server/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata() {
  return titleMetadata("adminData");
}

// Shown on PostgreSQL instead of the scheduled backup (README has a cron line).
const PG_DUMP_EXAMPLE = 'pg_dump --format=custom --file="kanbun-$(date +%F).dump" "$DATABASE_URL"';

const PROBLEM_KEYS: Record<BackupConfigProblem, DictKey> = {
  schedule: "scheduledBackupProblem_schedule",
  dirInAttachments: "scheduledBackupProblem_dirInAttachments",
  dirIsDatabase: "scheduledBackupProblem_dirIsDatabase",
  s3Prefix: "scheduledBackupProblem_s3Prefix",
  storage: "scheduledBackupProblem_storage",
};

function LastRun({ label, run, text, locale }: { label: string; run: BackupRunRecord | null; text: string; locale: Locale }) {
  return (
    <div className="sm:flex sm:gap-3">
      <dt className="text-ink-muted sm:w-44 shrink-0">{label}</dt>
      <dd className="min-w-0 break-words">
        {run ? (
          <>
            <RelativeTime iso={run.at.toISOString()} locale={locale} />
            {text && <span className="text-ink-muted">, {text}</span>}
          </>
        ) : (
          t("scheduledBackupNever", locale)
        )}
      </dd>
    </div>
  );
}

async function ScheduledBackupSection({ locale, card, attachmentsInS3 }: { locale: Locale; card: string; attachmentsInS3: boolean }) {
  const config = scheduledBackupConfig();
  const row = (label: string, value: ReactNode) => (
    <div className="sm:flex sm:gap-3">
      <dt className="text-ink-muted sm:w-44 shrink-0">{label}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </div>
  );
  let body: ReactNode;
  if (config.status === "notSqlite") {
    body = (
      <>
        <p className="text-sm text-ink-muted max-w-prose">{t("scheduledBackupPostgres", locale)}</p>
        <pre className="text-xs bg-ink/5 rounded p-3 overflow-x-auto" tabIndex={0}>
          <code>{PG_DUMP_EXAMPLE}</code>
        </pre>
        <p className="text-sm text-ink-muted max-w-prose">{t("scheduledBackupPostgresFiles", locale)}</p>
      </>
    );
  } else if (config.status === "on") {
    const { success, failure } = await lastScheduledBackupRuns();
    const dest = config.destination;
    const file = typeof success?.details.file === "string" ? success.details.file : "";
    const error = typeof failure?.details.error === "string" ? failure.details.error : "";
    body = (
      <>
        <p className="text-sm text-ink-muted max-w-prose">{t(attachmentsInS3 ? "scheduledBackupBodyS3" : "scheduledBackupBody", locale)}</p>
        <dl className="text-sm space-y-1.5" data-testid="scheduled-backup-details">
          {row(t("scheduledBackupStatus", locale), <span className="font-medium">{t("scheduledBackupOn", locale)}</span>)}
          {row(t("scheduledBackupSchedule", locale), t(config.schedule === "daily" ? "scheduledBackupDaily" : "scheduledBackupWeekly", locale))}
          {row(t("scheduledBackupKeepLabel", locale), tn("scheduledBackupKeep", config.keep, locale))}
          {row(
            t("scheduledBackupDestination", locale),
            dest.kind === "dir" ? (
              <>
                {t("scheduledBackupFolder", locale)} <code className="text-xs">{dest.dir}</code>
              </>
            ) : (
              t("scheduledBackupS3", locale).replace("{bucket}", dest.bucket).replace("{prefix}", dest.prefix)
            )
          )}
          <LastRun label={t("scheduledBackupLastSuccess", locale)} run={success} text={file} locale={locale} />
          {failure && <LastRun label={t("scheduledBackupLastFailure", locale)} run={failure} text={error} locale={locale} />}
        </dl>
        <ActionForm action={runScheduledBackupNowAction} success={t("scheduledBackupDone", locale)}>
          <button className={buttonClass("secondary", "md")}>
            <CalendarClock size={16} aria-hidden />
            {t("scheduledBackupRunNow", locale)}
          </button>
        </ActionForm>
      </>
    );
  } else {
    const text =
      config.status === "invalid"
        ? t(PROBLEM_KEYS[config.problem], locale)
        : t(config.status === "noDestination" ? "scheduledBackupNoDestination" : "scheduledBackupOff", locale);
    body = (
      <>
        <dl className="text-sm">{row(t("scheduledBackupStatus", locale), <span className="font-medium">{t("scheduledBackupOffLabel", locale)}</span>)}</dl>
        <p className={`text-sm max-w-prose ${config.status === "invalid" ? "border-l-2 border-warning pl-3" : "text-ink-muted"}`}>{text}</p>
      </>
    );
  }
  return (
    <section className={card} aria-labelledby="scheduled-backup-title" data-testid="scheduled-backup">
      <h2 id="scheduled-backup-title" className="text-md font-semibold">{t("scheduledBackupTitle", locale)}</h2>
      {body}
    </section>
  );
}

export default async function AdminDataPage() {
  const user = await requirePageUser();
  if (user.role !== "admin") redirect("/tasks");
  const locale = await getLocale();
  const sqlite = isSqliteUrl();
  let s3Bucket: string | null = null;
  try {
    const storage = attachmentStorage();
    if (storage.kind === "s3") s3Bucket = storage.s3.bucket;
  } catch {
    // Misconfigured storage is reported at startup; the page still works.
  }
  const s3Note = s3Bucket && (
    <p className="text-sm max-w-prose border-l-2 border-warning pl-3" data-testid="backup-s3-note">
      {t("backupAttachmentsS3", locale).replace("{bucket}", s3Bucket)}
    </p>
  );
  const card = "bg-surface border border-line rounded-panel p-4 space-y-3";

  return (
    <div className="space-y-6 max-w-3xl">
      <h1 className="text-xl font-semibold">{t("adminData", locale)}</h1>

      <section className={card} aria-labelledby="backup-title">
        <h2 id="backup-title" className="text-md font-semibold">{t("backupTitle", locale)}</h2>
        {sqlite ? (
          <>
            <p className="text-sm text-ink-muted max-w-prose">{t(s3Bucket ? "backupBodyS3" : "backupBody", locale)}</p>
            {s3Note}
            <a href="/api/admin/backup" download className={buttonClass("primary", "md")}>
              <Archive size={16} aria-hidden />
              {t("backupDownload", locale)}
            </a>
            <p className="text-sm text-ink-muted max-w-prose">{t("backupRestoreHint", locale)}</p>
          </>
        ) : (
          <>
            <p className="text-sm text-ink-muted max-w-prose">{t("backupUnsupported", locale)}</p>
            {s3Note}
          </>
        )}
      </section>

      <ScheduledBackupSection locale={locale} card={card} attachmentsInS3={!!s3Bucket} />

      <section className={card} aria-labelledby="export-title">
        <h2 id="export-title" className="text-md font-semibold">{t("exportAllTitle", locale)}</h2>
        <p className="text-sm text-ink-muted max-w-prose">{t("exportAllBody", locale)}</p>
        <div className="flex flex-wrap gap-2">
          <a href="/api/admin/export" download className={buttonClass("secondary", "md")}>
            <Download size={16} aria-hidden />
            {t("exportAllDownload", locale)}
          </a>
          <a href="/api/admin/export?activity=1" download className={buttonClass("secondary", "md")}>
            <Download size={16} aria-hidden />
            {t("exportAllWithHistory", locale)}
          </a>
        </div>
      </section>

      <section className={card} aria-labelledby="import-title">
        <h2 id="import-title" className="text-md font-semibold">{t("importTitle", locale)}</h2>
        <p className="text-sm text-ink-muted max-w-prose">{t("importAdminBody", locale)}</p>
        <Link href="/tasks/import" className={buttonClass("secondary", "md")}>
          <Upload size={16} aria-hidden />
          {t("importOpen", locale)}
        </Link>
      </section>
    </div>
  );
}
