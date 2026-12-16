import { prisma } from "@/lib/db-local";
import { can } from "@/lib/permissions";
import { publishBoardList } from "@/lib/realtime";
import { audit } from "@/server/audit";
import { syncUserGroupBoards } from "@/server/group-boards";

/**
 * What follows a change of someone's instance role, already saved: the audit
 * entry, and for a new guest the boards they owned. A guest is never a board
 * owner, so owned boards become member boards (each audited like any other
 * board role change). Then their SCIM groups, whose board roles depend on
 * whether they are a guest. Server-only.
 */
export async function afterRoleChange(
  user: { id: string; username: string; role: string },
  from: string,
  actor: { id: string; name: string } | null,
  extra: Record<string, unknown> = {},
): Promise<void> {
  if (from === user.role) return;
  const demoted = can.isGuest(user.role)
    ? await prisma.boardMember.findMany({
        where: { userId: user.id, role: "owner" },
        select: { boardId: true, board: { select: { name: true } } },
      })
    : [];
  if (demoted.length) {
    await prisma.boardMember.updateMany({ where: { userId: user.id, role: "owner" }, data: { role: "member" } });
  }
  await audit({
    action: "user.role",
    actor,
    target: { type: "user", id: user.id, name: user.username },
    details: { from, to: user.role, ...extra },
  });
  for (const m of demoted) {
    await audit({
      action: "board.memberRole",
      actor,
      target: { type: "board", id: m.boardId, name: m.board.name },
      details: { user: user.username, from: "owner", to: "member", ...extra },
    });
  }
  await syncUserGroupBoards(user.id, actor);
  publishBoardList();
}
