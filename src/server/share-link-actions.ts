"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/auth";
import { safeAction } from "@/server/safe-action";
import { issueShareLink, revokeShareLink } from "@/server/share-links";
import { isShareExpiryDays, type ShareExpiryDays } from "@/lib/share-links";

// The "Share link" dialog in the board header (board owners and admins).

const boardIdSchema = z.string().trim().min(1).max(64);

function boardIdOf(formData: FormData): string {
  const raw = formData.get("boardId");
  return boardIdSchema.parse(typeof raw === "string" ? raw : "");
}

/** Missing means "keep the link's expiry" (a new token for a link that is on). */
function expiryOf(formData: FormData): ShareExpiryDays | undefined {
  const raw = formData.get("expiresInDays");
  if (typeof raw !== "string" || raw === "") return undefined;
  const days = Number(raw);
  return isShareExpiryDays(days) ? days : 0;
}

/** Turns the link on or replaces its token. The URL is returned only here. */
export async function issueShareLinkAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const boardId = boardIdOf(formData);
    const { url, expiresAt, replaced } = await issueShareLink(
      { id: user.id, username: user.username, role: user.role },
      boardId,
      expiryOf(formData),
    );
    revalidatePath(`/tasks/${boardId}`);
    return { url, expiresAt: expiresAt?.toISOString() ?? null, replaced };
  });
}

/** Turns the link off: its URL stops working. */
export async function revokeShareLinkAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const boardId = boardIdOf(formData);
    await revokeShareLink({ id: user.id, username: user.username, role: user.role }, boardId);
    revalidatePath(`/tasks/${boardId}`);
  });
}
