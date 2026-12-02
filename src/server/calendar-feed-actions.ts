"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/auth";
import { safeAction } from "@/server/safe-action";
import { issueFeed, revokeFeed } from "@/server/calendar-feeds";

// Settings (personal feed) and the board header (board feed). An empty or
// missing boardId means the personal feed.
const boardIdSchema = z
  .string()
  .trim()
  .max(64)
  .nullable()
  .transform((v) => (v ? v : null));

function boardIdOf(formData: FormData): string | null {
  const raw = formData.get("boardId");
  return boardIdSchema.parse(typeof raw === "string" ? raw : null);
}

function refresh(boardId: string | null) {
  revalidatePath(boardId ? `/tasks/${boardId}` : "/settings");
}

/** Creates the feed or replaces its token. The URLs are returned only here. */
export async function issueCalendarFeedAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const boardId = boardIdOf(formData);
    const { urls, replaced } = await issueFeed({ id: user.id, username: user.username, role: user.role }, boardId);
    refresh(boardId);
    return { ...urls, replaced };
  });
}

/** Turns the feed off: its URL stops working. */
export async function revokeCalendarFeedAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const boardId = boardIdOf(formData);
    await revokeFeed({ id: user.id, username: user.username, role: user.role }, boardId);
    refresh(boardId);
  });
}
