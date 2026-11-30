// Job: scheduled backups. Off until the operator sets BACKUP_SCHEDULE (daily
// or weekly). Each run writes the same .tar.gz as the one-click backup
// (createBackupStream in ../backup.ts) to BACKUP_DIR, or, without it, to the
// S3 bucket that holds the attachments under BACKUP_S3_PREFIX (default
// `backups/`). After a successful write the oldest archives beyond BACKUP_KEEP
// (default 7) are deleted. Every run is recorded in the audit log; a failed
// run deletes nothing.
//
// SQLite only, like the download: on PostgreSQL the job does nothing and the
// admin page points to pg_dump. The job ticks hourly under the job lock
// (./lock.ts); a run is due when the newest archive at the destination is
// older than the schedule, so a restart does not write another one.

import { createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat, unlink } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { prisma } from "@/lib/db-local";
import { attachmentStorageFrom, sqliteDatabasePathFrom } from "@/server/attachment-storage";
import { audit } from "@/server/audit";
import { BACKUP_FILE_RE, backupFileTime, createBackupStream, isSqliteUrl } from "@/server/backup";
import { S3Client, type S3Config } from "@/server/s3";

type Env = Record<string, string | undefined>;

export type BackupSchedule = "daily" | "weekly";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
export const SCHEDULE_MS: Record<BackupSchedule, number> = { daily: DAY, weekly: 7 * DAY };
// The job runs hourly; a little slack keeps the backup time from drifting later.
const SLACK_MS = 30 * 60 * 1000;
export const DEFAULT_KEEP = 7;
export const MAX_KEEP = 365;
const DEFAULT_S3_PREFIX = "backups";
// A single PUT of the archive; a large database on a slow link needs time.
const S3_UPLOAD_TIMEOUT_MS = 30 * 60 * 1000;

export type BackupDestinationConfig =
  | { kind: "dir"; dir: string }
  | { kind: "s3"; s3: S3Config; bucket: string; prefix: string };

/** Why a configured schedule can not run. Each has a `scheduledBackupProblem_<code>` text. */
export type BackupConfigProblem = "schedule" | "dirInAttachments" | "dirIsDatabase" | "s3Prefix" | "storage";

export type ScheduledBackupConfig =
  | { status: "notSqlite" }
  | { status: "off" }
  | { status: "noDestination"; schedule: BackupSchedule; keep: number }
  | { status: "invalid"; problem: BackupConfigProblem }
  | { status: "on"; schedule: BackupSchedule; keep: number; destination: BackupDestinationConfig };

/** BACKUP_KEEP: a whole number from 1 to 365, default 7. */
export function backupKeepFrom(env: Env): number {
  const raw = env.BACKUP_KEEP?.trim();
  const n = raw ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return DEFAULT_KEEP;
  return Math.min(MAX_KEEP, Math.max(1, Math.floor(n)));
}

const inside = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

/** What the environment asks for. Never throws; problems come back as `invalid`. */
export function scheduledBackupConfigFrom(env: Env, cwd: string): ScheduledBackupConfig {
  if (!isSqliteUrl(env.DATABASE_URL)) return { status: "notSqlite" };
  const raw = (env.BACKUP_SCHEDULE ?? "").trim().toLowerCase();
  if (!raw || raw === "off" || raw === "0" || raw === "false" || raw === "no") return { status: "off" };
  if (raw !== "daily" && raw !== "weekly") return { status: "invalid", problem: "schedule" };
  const schedule: BackupSchedule = raw;
  const keep = backupKeepFrom(env);

  let storage;
  try {
    storage = attachmentStorageFrom(env, cwd);
  } catch {
    return { status: "invalid", problem: "storage" };
  }

  const dirSetting = env.BACKUP_DIR?.trim();
  if (dirSetting) {
    // Resolved like ATTACHMENTS_DIR, against the working directory.
    const dir = path.resolve(cwd, dirSetting);
    const db = sqliteDatabasePathFrom(env, cwd);
    if (db && inside(dir, path.resolve(db))) return { status: "invalid", problem: "dirIsDatabase" };
    // Archives in the attachments folder would land in the next backup.
    if (storage.kind === "local" && inside(dir, path.resolve(storage.dir))) return { status: "invalid", problem: "dirInAttachments" };
    return { status: "on", schedule, keep, destination: { kind: "dir", dir } };
  }

  if (storage.kind === "s3") {
    const prefix = (env.BACKUP_S3_PREFIX ?? DEFAULT_S3_PREFIX).trim().replace(/^\/+|\/+$/g, "");
    const backupPrefix = prefix ? `${prefix}/` : "";
    // Never among the attachment objects: a prefix of its own, outside theirs.
    const attachmentsPrefix = storage.s3.prefix;
    if (!backupPrefix || (attachmentsPrefix && backupPrefix.startsWith(attachmentsPrefix))) {
      return { status: "invalid", problem: "s3Prefix" };
    }
    return {
      status: "on",
      schedule,
      keep,
      destination: { kind: "s3", s3: { ...storage.s3, prefix: backupPrefix }, bucket: storage.s3.bucket, prefix: backupPrefix },
    };
  }
  return { status: "noDestination", schedule, keep };
}

export const scheduledBackupConfig = () => scheduledBackupConfigFrom(process.env, /* turbopackIgnore: true */ process.cwd());

/** True when the newest backup (null: none yet) is old enough for the next one. */
export function backupDue(last: Date | null, now: Date, schedule: BackupSchedule): boolean {
  if (!last) return true;
  return now.getTime() - last.getTime() >= SCHEDULE_MS[schedule] - SLACK_MS;
}

/** The time of the newest archive among the names, from their stamps. */
export function newestBackupTime(names: string[]): Date | null {
  let newest: Date | null = null;
  for (const name of names) {
    const at = backupFileTime(name);
    if (at && (!newest || at > newest)) newest = at;
  }
  return newest;
}

/** The archives to delete so that `keep` remain, never the one just written. */
export function backupsToPrune(names: string[], keep: number, current: string): string[] {
  const others = names
    .filter((n) => n !== current && BACKUP_FILE_RE.test(n))
    .sort()
    .reverse();
  return others.slice(Math.max(0, keep - 1));
}

// ---------------------------------------------------------------------------
// Destinations
// ---------------------------------------------------------------------------

export interface BackupDestination {
  readonly kind: "dir" | "s3";
  /** Names of the backup archives there (kanbun-backup-*.tar.gz only). */
  list(): Promise<string[]>;
  /** Writes the archive under its name; resolves to its size in bytes. */
  write(name: string, stream: Readable): Promise<number>;
  remove(name: string): Promise<void>;
}

function checkedName(name: string): string {
  if (!BACKUP_FILE_RE.test(name)) throw new Error(`not a backup archive name: ${name}`);
  return name;
}

const TMP_RE = /^\.kanbun-backup-.*\.tar\.gz\.tmp$/;

export function dirDestination(dir: string): BackupDestination {
  return {
    kind: "dir",
    async list() {
      try {
        return (await readdir(dir)).filter((n) => BACKUP_FILE_RE.test(n));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw err;
      }
    },
    async write(name, stream) {
      const target = path.join(dir, checkedName(name));
      // Written under a temporary name, then renamed: a crash never leaves a
      // partial archive under a backup's name.
      const tmp = path.join(dir, `.${name}.tmp`);
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        // Leftovers of a run that crashed halfway.
        for (const n of await readdir(dir)) if (TMP_RE.test(n)) await rm(path.join(dir, n), { force: true });
        await pipeline(stream, createWriteStream(tmp, { mode: 0o600 }));
        const { size } = await stat(tmp);
        await rename(tmp, target);
        return size;
      } catch (err) {
        stream.destroy();
        await rm(tmp, { force: true });
        throw err;
      }
    },
    async remove(name) {
      try {
        await unlink(path.join(dir, checkedName(name)));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    },
  };
}

export type BackupS3Client = Pick<S3Client, "list" | "put" | "delete">;

/** The backups prefix of the attachments bucket. `config.prefix` is the backups prefix. */
export function s3Destination(config: S3Config, client: BackupS3Client = new S3Client(config)): BackupDestination {
  return {
    kind: "s3",
    async list() {
      // Only archives directly under the prefix; nothing deeper is touched.
      return (await client.list()).map((o) => o.key).filter((k) => BACKUP_FILE_RE.test(k));
    },
    async write(name, stream) {
      // With S3 attachments the archive holds the database only, so it fits
      // in memory. One PUT: S3 shows the object only once it is complete, so
      // no temporary key is needed.
      const chunks: Buffer[] = [];
      try {
        checkedName(name);
        for await (const chunk of stream) chunks.push(chunk as Buffer);
      } catch (err) {
        stream.destroy();
        throw err;
      }
      const body = Buffer.concat(chunks);
      await client.put(name, body, "application/gzip", S3_UPLOAD_TIMEOUT_MS);
      return body.length;
    },
    async remove(name) {
      await client.delete(checkedName(name));
    },
  };
}

export function destinationFor(config: BackupDestinationConfig, s3Client?: BackupS3Client): BackupDestination {
  return config.kind === "dir" ? dirDestination(config.dir) : s3Destination(config.s3, s3Client);
}

/** Where the archives go, for the audit log and the admin page (no secrets). */
export function destinationLabel(config: BackupDestinationConfig): string {
  return config.kind === "dir" ? config.dir : `s3://${config.bucket}/${config.prefix}`;
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

export type BackupRunResult =
  | { status: "skipped"; reason: "notSqlite" | "off" | "noDestination" | "invalid" | "notDue" | "busy" }
  | { status: "done"; file: string; size: number; pruned: number }
  | { status: "failed"; error: string };

export interface BackupRunOptions {
  now?: Date;
  env?: Env;
  cwd?: string;
  /** Run even when the last backup is recent ("Run now"). */
  force?: boolean;
  /** The admin who started the run; none for the job. */
  actor?: { id: string; name?: string | null } | null;
  /** For tests: the S3 client to use instead of one built from the config. */
  s3Client?: BackupS3Client;
}

const globalForBackup = globalThis as unknown as { __kanbunBackupRunning?: boolean; __kanbunBackupWarned?: Set<string> };

function warnOnce(problem: string) {
  const warned = (globalForBackup.__kanbunBackupWarned ??= new Set());
  if (warned.has(problem)) return;
  warned.add(problem);
  console.warn(`[backup] scheduled backups are off: invalid configuration (${problem}), see Admin > Backup and export`);
}

export async function runScheduledBackup(options: BackupRunOptions = {}): Promise<BackupRunResult> {
  const now = options.now ?? new Date();
  const config = scheduledBackupConfigFrom(options.env ?? process.env, options.cwd ?? /* turbopackIgnore: true */ process.cwd());
  if (config.status !== "on") {
    if (config.status === "invalid") warnOnce(config.problem);
    return { status: "skipped", reason: config.status };
  }
  // One run at a time in this process: the job and "Run now" share it.
  if (globalForBackup.__kanbunBackupRunning) return { status: "skipped", reason: "busy" };
  globalForBackup.__kanbunBackupRunning = true;

  const dest = destinationFor(config.destination, options.s3Client);
  const base = {
    destination: config.destination.kind,
    location: destinationLabel(config.destination),
    schedule: config.schedule,
    trigger: options.actor ? "manual" : "schedule",
  };
  // Jobs have no request; a manual run records the admin's address.
  const who = options.actor ? { actor: options.actor } : { ip: null };
  try {
    let written: { file: string; size: number };
    try {
      if (!options.force && !backupDue(newestBackupTime(await dest.list()), now, config.schedule)) {
        return { status: "skipped", reason: "notDue" };
      }
      const backup = await createBackupStream();
      const size = await dest.write(backup.fileName, backup.stream);
      written = { file: backup.fileName, size };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.error("[backup] scheduled backup failed", err);
      await audit({ action: "backup.scheduledFailure", ...who, target: { type: "instance" }, details: { ...base, error } });
      return { status: "failed", error };
    }

    // Only after a successful write; a failed delete is logged, not fatal.
    let pruned = 0;
    try {
      for (const name of backupsToPrune(await dest.list(), config.keep, written.file)) {
        try {
          await dest.remove(name);
          pruned++;
        } catch (err) {
          console.error(`[backup] could not delete old backup ${name}`, err);
        }
      }
    } catch (err) {
      console.error("[backup] could not list old backups", err);
    }
    await audit({
      action: "backup.scheduled",
      ...who,
      target: { type: "instance" },
      details: { ...base, file: written.file, size: written.size, keep: config.keep, pruned },
    });
    return { status: "done", ...written, pruned };
  } finally {
    globalForBackup.__kanbunBackupRunning = false;
  }
}

export async function runScheduledBackupJob(): Promise<void> {
  await runScheduledBackup();
}

export interface BackupRunRecord {
  at: Date;
  details: Record<string, unknown>;
}

/** The newest successful and failed runs from the audit log, for the admin page. */
export async function lastScheduledBackupRuns(): Promise<{ success: BackupRunRecord | null; failure: BackupRunRecord | null }> {
  const pick = async (action: string): Promise<BackupRunRecord | null> => {
    const row = await prisma.auditLog.findFirst({
      where: { action },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { createdAt: true, details: true },
    });
    if (!row) return null;
    let details: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(row.details);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) details = parsed;
    } catch {
      // keep empty
    }
    return { at: row.createdAt, details };
  };
  const [success, failure] = await Promise.all([pick("backup.scheduled"), pick("backup.scheduledFailure")]);
  return { success, failure };
}
