"use server";

// Admin → Groups: which boards a SCIM group's members are on (docs/SCIM.md).

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRole } from "@/auth";
import { prisma } from "@/lib/db-local";
import { ActionError } from "@/lib/action-result";
import { BOARD_ROLES } from "@/lib/permissions";
import { audit } from "@/server/audit";
import { announceBoardChanges, groupTransaction, syncGroupBoards } from "@/server/group-boards";
import { safeAction } from "@/server/safe-action";

const linkSchema = z.object({
  groupId: z.string().min(1),
  boardId: z.string().min(1),
  role: z.enum(BOARD_ROLES),
});

async function load(groupId: string, boardId: string) {
  const [group, board] = await Promise.all([
    prisma.scimGroup.findUnique({ where: { id: groupId }, select: { displayName: true } }),
    prisma.board.findUnique({ where: { id: boardId }, select: { name: true } }),
  ]);
  if (!group || !board) throw new ActionError("notFound");
  return { group, board };
}

/** Links a group to a board, or changes the board role its members get. */
export async function setGroupBoardAction(formData: FormData) {
  return safeAction(async () => {
    const me = await requireRole("admin");
    const { groupId, boardId, role } = linkSchema.parse(Object.fromEntries(formData));
    const { group, board } = await load(groupId, boardId);
    const { before, changes } = await groupTransaction(async (tx) => {
      const key = { groupId_boardId: { groupId, boardId } };
      const before = await tx.scimGroupBoard.findUnique({ where: key, select: { role: true } });
      await tx.scimGroupBoard.upsert({ where: key, create: { groupId, boardId, role }, update: { role } });
      return { before, changes: await syncGroupBoards(tx, { boardIds: [boardId] }) };
    });
    const actor = { id: me.id, name: me.username };
    if (before?.role !== role) {
      await audit({
        action: before ? "scimGroup.boardRole" : "scimGroup.boardAdd",
        actor,
        target: { type: "board", id: boardId, name: board.name },
        details: { group: group.displayName, ...(before ? { from: before.role, to: role } : { role }) },
      });
    }
    await announceBoardChanges(changes, actor);
    revalidatePath("/admin/groups");
  });
}

/** Unlinks a group: whoever was on the board only through it leaves. */
export async function removeGroupBoardAction(formData: FormData) {
  return safeAction(async () => {
    const me = await requireRole("admin");
    const { groupId, boardId } = linkSchema.omit({ role: true }).parse(Object.fromEntries(formData));
    const { group, board } = await load(groupId, boardId);
    const { count, changes } = await groupTransaction(async (tx) => {
      const { count } = await tx.scimGroupBoard.deleteMany({ where: { groupId, boardId } });
      return { count, changes: await syncGroupBoards(tx, { boardIds: [boardId] }) };
    });
    const actor = { id: me.id, name: me.username };
    if (count) {
      await audit({
        action: "scimGroup.boardRemove",
        actor,
        target: { type: "board", id: boardId, name: board.name },
        details: { group: group.displayName },
      });
    }
    await announceBoardChanges(changes, actor);
    revalidatePath("/admin/groups");
  });
}
