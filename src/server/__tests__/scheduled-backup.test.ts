import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createTestDb } from "./test-db";

const holder = vi.hoisted(() => ({ db: null as unknown as PrismaClient }));
vi.mock("@/lib/db-local", () => ({
  get prisma() {
    return holder.db;
  },
}));

const {
  backupDue,
  backupKeepFrom,
  backupsToPrune,
  dirDestination,
  newestBackupTime,
  runScheduledBackup,
  scheduledBackupConfigFrom,
  lastScheduledBackupRuns,
} = await import("@/server/jobs/scheduled-backup");
const { backupFileName, backupFileTime, createBackup } = await import("@/server/backup");

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const CWD = "/srv/kanbun";

let cleanup: () => Promise<void>;
let dbUrl: string;
let work: string;
let attachments: string;
const KEY = "0123456789abcdef0123456789abcdef";

beforeAll(async () => {
  let db: PrismaClient;
  ({ db, cleanup, url: dbUrl } = createTestDb());
  holder.db = db;
  await db.user.create({ data: { username: "admin", passwordHash: "x", role: "admin" } });
  work = mkdtempSync(path.join(tmpdir(), "kanbun-sched-"));
  attachments = path.join(work, "attachments");
  mkdirSync(path.join(attachments, "01"), { recursive: true });
  writeFileSync(path.join(attachments, "01", KEY), "attachment bytes");
}, 60_000);

afterAll(async () => {
  await cleanup();
  rmSync(work, { recursive: true, force: true });
});

beforeEach(async () => {
  await holder.db.auditLog.deleteMany();
  vi.unstubAllEnvs();
  // createBackupStream reads the attachment storage from process.env.
  vi.stubEnv("DATABASE_URL", dbUrl);
  vi.stubEnv("ATTACHMENTS_DIR", attachments);
  vi.stubEnv("ATTACHMENTS_S3_BUCKET", "");
});

const name = (iso: string) => backupFileName(new Date(iso));

function freshDir(): string {
  return mkdtempSync(path.join(work, "out-"));
}

function tarList(file: string): string[] {
  return execFileSync("tar", ["-tzf", file]).toString().trim().split("\n").sort();
}

const env = (over: Record<string, string>) => ({ DATABASE_URL: dbUrl, ATTACHMENTS_DIR: attachments, ...over });

describe("configuration", () => {
  it("stays off by default and on PostgreSQL", () => {
    expect(scheduledBackupConfigFrom({ DATABASE_URL: "file:/data/kanbun.db" }, CWD)).toEqual({ status: "off" });
    expect(scheduledBackupConfigFrom({ DATABASE_URL: "file:/data/kanbun.db", BACKUP_SCHEDULE: "off" }, CWD)).toEqual({ status: "off" });
    expect(
      scheduledBackupConfigFrom({ DATABASE_URL: "postgresql://u:p@db/kanbun", BACKUP_SCHEDULE: "daily", BACKUP_DIR: "/data/backups" }, CWD)
    ).toEqual({ status: "notSqlite" });
  });

  it("needs a destination", () => {
    expect(scheduledBackupConfigFrom({ DATABASE_URL: "file:/data/kanbun.db", BACKUP_SCHEDULE: "daily" }, CWD)).toEqual({
      status: "noDestination",
      schedule: "daily",
      keep: 7,
    });
  });

  it("resolves BACKUP_DIR like ATTACHMENTS_DIR", () => {
    expect(scheduledBackupConfigFrom({ DATABASE_URL: "file:/data/kanbun.db", BACKUP_SCHEDULE: "weekly", BACKUP_DIR: "backups", BACKUP_KEEP: "14" }, CWD)).toEqual({
      status: "on",
      schedule: "weekly",
      keep: 14,
      destination: { kind: "dir", dir: path.resolve(CWD, "backups") },
    });
  });

  it("rejects a BACKUP_DIR inside the attachments folder or at the database file", () => {
    const base = { DATABASE_URL: "file:/data/kanbun.db", BACKUP_SCHEDULE: "daily" };
    expect(scheduledBackupConfigFrom({ ...base, BACKUP_DIR: "/data/attachments" }, CWD)).toEqual({ status: "invalid", problem: "dirInAttachments" });
    expect(scheduledBackupConfigFrom({ ...base, BACKUP_DIR: "/data/attachments/backups" }, CWD)).toEqual({ status: "invalid", problem: "dirInAttachments" });
    expect(scheduledBackupConfigFrom({ ...base, ATTACHMENTS_DIR: "/files", BACKUP_DIR: "/files/b" }, CWD)).toEqual({ status: "invalid", problem: "dirInAttachments" });
    expect(scheduledBackupConfigFrom({ ...base, BACKUP_DIR: "/data/kanbun.db" }, CWD)).toEqual({ status: "invalid", problem: "dirIsDatabase" });
    // Next to the database (and the attachments folder) is fine.
    expect(scheduledBackupConfigFrom({ ...base, BACKUP_DIR: "/data/backups" }, CWD)).toMatchObject({ status: "on" });
    expect(scheduledBackupConfigFrom({ ...base, BACKUP_DIR: "/data/attachments-backups" }, CWD)).toMatchObject({ status: "on" });
  });

  it("rejects an unknown schedule", () => {
    expect(scheduledBackupConfigFrom({ DATABASE_URL: "file:/data/kanbun.db", BACKUP_SCHEDULE: "hourly", BACKUP_DIR: "/b" }, CWD)).toEqual({
      status: "invalid",
      problem: "schedule",
    });
  });

  it("uses the attachments bucket under its own prefix", () => {
    const s3 = {
      DATABASE_URL: "file:/data/kanbun.db",
      BACKUP_SCHEDULE: "daily",
      ATTACHMENTS_S3_BUCKET: "files",
      ATTACHMENTS_S3_ACCESS_KEY_ID: "id",
      ATTACHMENTS_S3_SECRET_ACCESS_KEY: "secret",
    };
    const on = scheduledBackupConfigFrom(s3, CWD);
    expect(on).toMatchObject({ status: "on", destination: { kind: "s3", bucket: "files", prefix: "backups/", s3: { prefix: "backups/", bucket: "files" } } });
    expect(scheduledBackupConfigFrom({ ...s3, BACKUP_S3_PREFIX: "/kanbun/backups/" }, CWD)).toMatchObject({ destination: { prefix: "kanbun/backups/" } });
    expect(scheduledBackupConfigFrom({ ...s3, BACKUP_S3_PREFIX: "" }, CWD)).toEqual({ status: "invalid", problem: "s3Prefix" });
    expect(scheduledBackupConfigFrom({ ...s3, ATTACHMENTS_S3_PREFIX: "prod", BACKUP_S3_PREFIX: "prod/backups" }, CWD)).toEqual({ status: "invalid", problem: "s3Prefix" });
    expect(scheduledBackupConfigFrom({ ...s3, ATTACHMENTS_S3_PREFIX: "prod" }, CWD)).toMatchObject({ status: "on", destination: { prefix: "backups/" } });
    // BACKUP_DIR wins over the bucket.
    expect(scheduledBackupConfigFrom({ ...s3, BACKUP_DIR: "/b" }, CWD)).toMatchObject({ destination: { kind: "dir", dir: "/b" } });
    expect(scheduledBackupConfigFrom({ ...s3, ATTACHMENTS_S3_ACCESS_KEY_ID: "" }, CWD)).toEqual({ status: "invalid", problem: "storage" });
  });

  it("keeps 1 to 365 archives, 7 by default", () => {
    expect(backupKeepFrom({})).toBe(7);
    expect(backupKeepFrom({ BACKUP_KEEP: "abc" })).toBe(7);
    expect(backupKeepFrom({ BACKUP_KEEP: "0" })).toBe(1);
    expect(backupKeepFrom({ BACKUP_KEEP: "30" })).toBe(30);
    expect(backupKeepFrom({ BACKUP_KEEP: "9999" })).toBe(365);
  });
});

describe("due and prune rules", () => {
  const now = new Date("2026-12-01T03:00:00Z");

  it("is due without a backup, and after the interval minus a little slack", () => {
    expect(backupDue(null, now, "daily")).toBe(true);
    expect(backupDue(new Date(now.getTime() - 23 * HOUR), now, "daily")).toBe(false);
    expect(backupDue(new Date(now.getTime() - 23.5 * HOUR), now, "daily")).toBe(true);
    expect(backupDue(new Date(now.getTime() - DAY), now, "daily")).toBe(true);
    expect(backupDue(new Date(now.getTime() - 3 * DAY), now, "weekly")).toBe(false);
    expect(backupDue(new Date(now.getTime() - 7 * DAY), now, "weekly")).toBe(true);
  });

  it("reads the time from archive names only", () => {
    expect(backupFileTime("kanbun-backup-2026-11-30-03-00.tar.gz")).toEqual(new Date("2026-11-30T03:00:00Z"));
    expect(backupFileTime("kanbun-backup-latest.tar.gz")).toBeNull();
    expect(newestBackupTime(["notes.txt", name("2026-11-28T03:00Z"), name("2026-11-30T03:00Z"), name("2026-11-29T03:00Z")])).toEqual(
      new Date("2026-11-30T03:00:00Z")
    );
    expect(newestBackupTime(["notes.txt"])).toBeNull();
  });

  it("prunes the oldest beyond keep, never the new one or other files", () => {
    const names = ["a.txt", name("2026-11-27T03:00Z"), name("2026-11-28T03:00Z"), name("2026-11-29T03:00Z"), name("2026-11-30T03:00Z")];
    expect(backupsToPrune(names, 2, name("2026-11-30T03:00Z"))).toEqual([name("2026-11-28T03:00Z"), name("2026-11-27T03:00Z")]);
    expect(backupsToPrune(names, 7, name("2026-11-30T03:00Z"))).toEqual([]);
    // A stray archive from the future does not push out the one just written.
    expect(backupsToPrune([name("2099-01-01T00:00Z"), name("2026-11-30T03:00Z")], 1, name("2026-11-30T03:00Z"))).toEqual([
      name("2099-01-01T00:00Z"),
    ]);
  });
});

describe("runs to a folder", () => {
  it("skips when off, unconfigured or not SQLite", async () => {
    expect(await runScheduledBackup({ env: env({}) })).toEqual({ status: "skipped", reason: "off" });
    expect(await runScheduledBackup({ env: { DATABASE_URL: dbUrl, BACKUP_SCHEDULE: "daily" } })).toEqual({ status: "skipped", reason: "noDestination" });
    expect(await runScheduledBackup({ env: { DATABASE_URL: "postgresql://x@db/k", BACKUP_SCHEDULE: "daily", BACKUP_DIR: freshDir() } })).toEqual({
      status: "skipped",
      reason: "notSqlite",
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await runScheduledBackup({ env: env({ BACKUP_SCHEDULE: "daily", BACKUP_DIR: path.join(attachments, "b") }) })).toEqual({
      status: "skipped",
      reason: "invalid",
    });
    warn.mockRestore();
    expect(await holder.db.auditLog.count()).toBe(0);
  });

  it("writes the same archive as the download, then skips until due", async () => {
    const dir = freshDir();
    const now = new Date();
    const result = await runScheduledBackup({ now, env: env({ BACKUP_SCHEDULE: "daily", BACKUP_DIR: dir }) });
    expect(result).toMatchObject({ status: "done", pruned: 0 });
    if (result.status !== "done") throw new Error("expected a backup");
    expect(readdirSync(dir)).toEqual([result.file]);
    const file = path.join(dir, result.file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(file).size).toBe(result.size);

    const download = await createBackup();
    const downloaded = path.join(work, download.fileName);
    await pipeline(Readable.fromWeb(download.stream as import("node:stream/web").ReadableStream), createWriteStream(downloaded));
    expect(tarList(file)).toEqual(tarList(downloaded));
    expect(tarList(file)).toEqual(["attachments/01/" + KEY, "backup.json", "kanbun.db"]);

    // A restart an hour later finds the archive and does nothing.
    expect(await runScheduledBackup({ now: new Date(now.getTime() + HOUR), env: env({ BACKUP_SCHEDULE: "daily", BACKUP_DIR: dir }) })).toEqual({
      status: "skipped",
      reason: "notDue",
    });

    const entries = await holder.db.auditLog.findMany();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ action: "backup.scheduled", actorId: null, ip: null, targetType: "instance" });
    expect(JSON.parse(entries[0].details)).toMatchObject({
      file: result.file,
      destination: "dir",
      location: dir,
      size: result.size,
      keep: 7,
      pruned: 0,
      schedule: "daily",
      trigger: "schedule",
    });
    const runs = await lastScheduledBackupRuns();
    expect(runs.success?.details.file).toBe(result.file);
    expect(runs.failure).toBeNull();
  });

  it("keeps the newest N and leaves other files alone", async () => {
    const dir = freshDir();
    const old = ["2026-11-01T03:00Z", "2026-11-02T03:00Z", "2026-11-03T03:00Z"].map(name);
    for (const n of old) writeFileSync(path.join(dir, n), "old");
    writeFileSync(path.join(dir, "notes.txt"), "keep me");
    writeFileSync(path.join(dir, "kanbun.db"), "keep me");
    const result = await runScheduledBackup({ env: env({ BACKUP_SCHEDULE: "daily", BACKUP_DIR: dir, BACKUP_KEEP: "2" }) });
    expect(result).toMatchObject({ status: "done", pruned: 2 });
    if (result.status !== "done") throw new Error("expected a backup");
    expect(readdirSync(dir).sort()).toEqual([old[2], "kanbun.db", result.file, "notes.txt"].sort());
  });

  it("forces a run when asked, recorded as manual", async () => {
    const dir = freshDir();
    writeFileSync(path.join(dir, backupFileName(new Date())), "recent");
    const result = await runScheduledBackup({ force: true, actor: { id: "u1", name: "admin" }, env: env({ BACKUP_SCHEDULE: "weekly", BACKUP_DIR: dir }) });
    expect(result.status).toBe("done");
    const entry = await holder.db.auditLog.findFirstOrThrow();
    expect(entry).toMatchObject({ action: "backup.scheduled", actorId: "u1", actorName: "admin" });
    expect(JSON.parse(entry.details)).toMatchObject({ trigger: "manual" });
  });

  it("records a failure and deletes nothing", async () => {
    const dir = freshDir();
    const old = [name("2026-11-01T03:00Z"), name("2026-11-02T03:00Z")];
    for (const n of old) writeFileSync(path.join(dir, n), "old");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // A file where the folder should be: the write fails.
    const blocked = path.join(dir, "blocked");
    writeFileSync(blocked, "");
    const result = await runScheduledBackup({ env: env({ BACKUP_SCHEDULE: "daily", BACKUP_DIR: blocked, BACKUP_KEEP: "1" }) });
    error.mockRestore();
    expect(result.status).toBe("failed");
    expect(readdirSync(dir).sort()).toEqual([...old, "blocked"].sort());
    const entry = await holder.db.auditLog.findFirstOrThrow();
    expect(entry.action).toBe("backup.scheduledFailure");
    expect(JSON.parse(entry.details)).toMatchObject({ destination: "dir", schedule: "daily", trigger: "schedule", error: expect.any(String) });
    expect((await lastScheduledBackupRuns()).failure?.details.error).toBeTruthy();
  });

  it("never leaves a partial archive under a backup's name", async () => {
    const dir = freshDir();
    writeFileSync(path.join(dir, ".kanbun-backup-2026-11-01-03-00.tar.gz.tmp"), "left by a crash");
    const failing = new Readable({
      read() {
        this.destroy(new Error("disk full"));
      },
    });
    await expect(dirDestination(dir).write(name("2026-12-01T03:00Z"), failing)).rejects.toThrow("disk full");
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("runs to S3", () => {
  function fakeS3(failPut = false) {
    const objects = new Map<string, Buffer>();
    return {
      objects,
      client: {
        async list() {
          return [...objects.keys()].map((key) => ({ key, size: objects.get(key)!.length, lastModified: null }));
        },
        async put(key: string, body: Uint8Array) {
          if (failPut) throw new Error("S3 PUT failed: HTTP 503");
          objects.set(key, Buffer.from(body));
        },
        async delete(key: string) {
          objects.delete(key);
        },
      },
    };
  }
  const s3Env = (over: Record<string, string> = {}) => ({
    DATABASE_URL: dbUrl,
    BACKUP_SCHEDULE: "daily",
    ATTACHMENTS_S3_BUCKET: "files",
    ATTACHMENTS_S3_ACCESS_KEY_ID: "id",
    ATTACHMENTS_S3_SECRET_ACCESS_KEY: "secret",
    ...over,
  });

  it("uploads the archive and prunes only backup objects", async () => {
    vi.stubEnv("ATTACHMENTS_S3_BUCKET", "files");
    vi.stubEnv("ATTACHMENTS_S3_ACCESS_KEY_ID", "id");
    vi.stubEnv("ATTACHMENTS_S3_SECRET_ACCESS_KEY", "secret");
    const s3 = fakeS3();
    for (const n of ["2026-11-01T03:00Z", "2026-11-02T03:00Z", "2026-11-03T03:00Z"].map(name)) s3.objects.set(n, Buffer.from("old"));
    s3.objects.set("nested/" + name("2026-10-01T03:00Z"), Buffer.from("not ours"));
    s3.objects.set("readme.txt", Buffer.from("not ours"));
    const result = await runScheduledBackup({ env: s3Env({ BACKUP_KEEP: "2" }), s3Client: s3.client });
    expect(result).toMatchObject({ status: "done", pruned: 2 });
    if (result.status !== "done") throw new Error("expected a backup");
    expect([...s3.objects.keys()].sort()).toEqual([name("2026-11-03T03:00Z"), result.file, "nested/" + name("2026-10-01T03:00Z"), "readme.txt"].sort());
    // With S3 attachments the archive holds the database only, like the download.
    const file = path.join(work, "from-s3.tar.gz");
    writeFileSync(file, s3.objects.get(result.file)!);
    expect(tarList(file)).toEqual(["backup.json", "kanbun.db"]);
    const entry = await holder.db.auditLog.findFirstOrThrow();
    expect(JSON.parse(entry.details)).toMatchObject({ destination: "s3", location: "s3://files/backups/", keep: 2, pruned: 2 });
  });

  it("does not prune when the upload fails", async () => {
    vi.stubEnv("ATTACHMENTS_S3_BUCKET", "files");
    vi.stubEnv("ATTACHMENTS_S3_ACCESS_KEY_ID", "id");
    vi.stubEnv("ATTACHMENTS_S3_SECRET_ACCESS_KEY", "secret");
    const s3 = fakeS3(true);
    for (const n of ["2026-11-01T03:00Z", "2026-11-02T03:00Z"].map(name)) s3.objects.set(n, Buffer.from("old"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await runScheduledBackup({ env: s3Env({ BACKUP_KEEP: "1" }), s3Client: s3.client });
    error.mockRestore();
    expect(result).toEqual({ status: "failed", error: "S3 PUT failed: HTTP 503" });
    expect(s3.objects.size).toBe(2);
    const entry = await holder.db.auditLog.findFirstOrThrow();
    expect(entry.action).toBe("backup.scheduledFailure");
    expect(JSON.parse(entry.details)).toMatchObject({ destination: "s3", error: "S3 PUT failed: HTTP 503" });
  });
});
