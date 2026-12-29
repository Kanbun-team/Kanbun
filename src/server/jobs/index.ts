// Background jobs. Each feature adds one entry to JOBS. Started once per
// process from src/instrumentation.ts on the Node.js runtime. With several
// instances (REDIS_URL set) each run is claimed through a Redis lock first, so
// only one instance runs it (see ./lock.ts).

import { claimJobRun } from "./lock";
import { runRecurringCards } from "./recurring";

export interface Job {
  name: string;
  /** How often to run, in milliseconds. */
  everyMs: number;
  run: () => Promise<void>;
}

const JOBS: Job[] = [
  {
    name: "dueSoon",
    everyMs: 15 * 60 * 1000,
    run: async () => {
      const { runDueSoon } = await import("./due-soon");
      await runDueSoon();
    },
  },
  {
    name: "digest",
    everyMs: 60 * 60 * 1000,
    run: async () => {
      const { runDigest } = await import("./digest");
      await runDigest();
    },
  },
  {
    // Webhook and chat notification outboxes: deliveries left pending by a
    // restart, a crash or another instance. New deliveries and retries are sent at once by the
    // process that queued them; this is the safety net.
    name: "webhooks",
    everyMs: 15_000,
    run: async () => {
      const [{ runWebhookQueue }, { runChatQueue }] = await Promise.all([import("../webhooks"), import("../chat-notifications")]);
      await Promise.all([runWebhookQueue(), runChatQueue()]);
    },
  },
  {
    // Automations: "when a card's deadline passes" rules. Idempotent per
    // rule, card and deadline (see runDeadlineRules).
    name: "automation-deadlines",
    everyMs: 5 * 60 * 1000,
    run: async () => {
      const { runDeadlineJob } = await import("./automation-deadlines");
      await runDeadlineJob();
    },
  },
  {
    // Card archive: cards in a board's last column for longer than the
    // board's "archive after N days". Idempotent: archived cards are skipped.
    name: "auto-archive",
    everyMs: 60 * 60 * 1000,
    run: async () => {
      const { runAutoArchiveJob } = await import("./auto-archive");
      await runAutoArchiveJob();
    },
  },
  {
    // Scheduled backups (BACKUP_SCHEDULE, off by default, SQLite only). The
    // hourly tick only notices when a run is due: the newest archive at the
    // destination decides, so a restart does not write another one.
    name: "scheduled-backup",
    everyMs: 60 * 60 * 1000,
    run: async () => {
      const { runScheduledBackupJob } = await import("./scheduled-backup");
      await runScheduledBackupJob();
    },
  },
  {
    // Email to card: each enabled board mailbox is checked every two minutes
    // (later after failures, see nextCheckAt). The tick runs every minute;
    // a mailbox is claimed before it is polled, so runs never overlap.
    name: "email-to-card",
    everyMs: 60_000,
    run: async () => {
      const { runEmailToCard } = await import("../email-to-card");
      await runEmailToCard();
    },
  },
  // Recurring cards: due schedules create their card within a minute.
  { name: "recurring-cards", everyMs: 60_000, run: async () => void (await runRecurringCards()) },
  {
    // Audit log retention (AUDIT_RETENTION_DAYS, default 365 days).
    name: "audit-purge",
    everyMs: 6 * 60 * 60 * 1000,
    run: async () => {
      const { runAuditPurge } = await import("./audit-purge");
      await runAuditPurge();
    },
  },
  {
    // Trash older than 30 days, with the card history of what it held. Also
    // done on every delete; this covers instances where nobody deletes.
    name: "trash-purge",
    everyMs: 6 * 60 * 60 * 1000,
    run: async () => {
      const { runTrashPurge } = await import("../trash");
      await runTrashPurge();
    },
  },
  {
    // Expired OAuth codes and tokens of apps connected to the MCP endpoint.
    name: "oauth-prune",
    everyMs: 60 * 60 * 1000,
    run: async () => {
      const { pruneOAuthTokens } = await import("../oauth");
      await pruneOAuthTokens();
    },
  },
];

const globalForJobs = globalThis as unknown as { __kanbunJobsStarted?: boolean };

export function startJobs(): void {
  if (globalForJobs.__kanbunJobsStarted || process.env.KANBUN_DISABLE_JOBS === "1") return;
  globalForJobs.__kanbunJobsStarted = true;
  for (const job of JOBS) {
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        if (!(await claimJobRun(job.name, job.everyMs))) return;
        await job.run();
      } catch (err) {
        console.error(`[jobs] ${job.name} failed`, err);
      } finally {
        running = false;
      }
    };
    // First run shortly after boot, then on the interval.
    setTimeout(tick, 5_000).unref?.();
    setInterval(tick, job.everyMs).unref?.();
  }
}
