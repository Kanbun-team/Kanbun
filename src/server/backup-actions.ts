"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/auth";
import { ActionError } from "@/lib/action-result";
import { runScheduledBackup } from "@/server/jobs/scheduled-backup";
import { safeAction } from "@/server/safe-action";

// "Run now" on Admin > Backup and export: one scheduled backup at once, with
// the same write, prune and audit entry as the job (recorded as manual).

export async function runScheduledBackupNowAction() {
  return safeAction(async () => {
    const user = await requireRole("admin");
    const result = await runScheduledBackup({ force: true, actor: { id: user.id, name: user.username } });
    revalidatePath("/admin/data");
    if (result.status === "failed") throw new ActionError("backupFailed");
    if (result.status === "skipped") throw new ActionError(result.reason === "busy" ? "backupBusy" : "invalid");
    return { file: result.file };
  });
}
