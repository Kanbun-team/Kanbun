import { prisma } from "@/lib/db-local";
import { auth } from "@/auth";
import { ActionError } from "@/lib/action-result";
import { asBoardRole, boardRoleCanEdit, can, type BoardRole } from "@/lib/permissions";

// The one place that decides what a signed-in user (or an API token's owner)
// may do on a board. Every server action, page and REST endpoint goes
// through loadBoardAccess / resolveBoardAccess; see docs/ROLES.md.
//
//   need "edit" (the default): owners, members and admins. Observers get
//                              "forbidden", so a write is refused unless the
//                              caller explicitly asked for less.
//   need "view":               anyone on the board, observers included:
//                              reading, commenting, watching, pinning.

export type AccessNeed = "view" | "edit";

export type BoardAccess = {
  userId: string;
  role: string;
  isAdmin: boolean;
  /** The user is an instance guest (sees only the boards they are on). */
  isGuest: boolean;
  boardId: string;
  boardRole: BoardRole | "admin";
  /** Can move, create, edit, archive and delete things on the board. */
  canEdit: boolean;
};

export async function loadBoardAccess(boardId: string, need: AccessNeed = "edit"): Promise<BoardAccess> {
  const session = await auth();
  const user = session?.user;
  if (!user?.id) throw new ActionError("unauthorized");
  return resolveBoardAccess({ id: user.id, role: user.role }, boardId, need);
}

/** Board access for a known user (a session user or an API token's owner). */
export async function resolveBoardAccess(
  user: { id: string; role: string },
  boardId: string,
  need: AccessNeed = "edit"
): Promise<BoardAccess> {
  const board = await prisma.board.findUnique({
    where: { id: boardId },
    select: { id: true },
  });
  if (!board) throw new ActionError("notFound");

  if (can.isAdmin(user.role)) {
    return {
      userId: user.id,
      role: user.role,
      isAdmin: true,
      isGuest: false,
      boardId,
      boardRole: "admin",
      canEdit: true,
    };
  }

  const member = await prisma.boardMember.findUnique({
    where: { boardId_userId: { boardId, userId: user.id } },
    select: { role: true },
  });
  if (!member) throw new ActionError("forbidden");

  const isGuest = can.isGuest(user.role);
  let boardRole = asBoardRole(member.role);
  // A guest is never an owner, even if a row says so (e.g. an owner who was
  // marked as guest later): they keep member rights at most.
  if (isGuest && boardRole === "owner") boardRole = "member";
  const access: BoardAccess = {
    userId: user.id,
    role: user.role,
    isAdmin: false,
    isGuest,
    boardId,
    boardRole,
    canEdit: boardRoleCanEdit(boardRole),
  };
  if (need === "edit") requireEdit(access);
  return access;
}

export function canManageBoard(access: BoardAccess): boolean {
  return access.isAdmin || access.boardRole === "owner";
}

export function canEditBoard(access: BoardAccess): boolean {
  return access.canEdit;
}

/** Throws "forbidden" for observers. */
export function requireEdit(access: BoardAccess): BoardAccess {
  if (!access.canEdit) throw new ActionError("forbidden");
  return access;
}

/**
 * Prisma filter for "boards this user can open": every board for admins,
 * else boards they are a member of (in any role). Board lists, search, the
 * palette and calendar feeds all use it, which is what keeps guests inside
 * the boards they were invited to.
 */
export function visibleBoardsWhere(user: { id: string; role: string }): { members?: { some: { userId: string } } } {
  return can.isAdmin(user.role) ? {} : { members: { some: { userId: user.id } } };
}

/**
 * Whether `viewer` may see `targetUserId` at all (profile pages, people
 * pickers). Admins, members and the user themselves always can; a guest only
 * sees people who share a board with them.
 */
export async function canSeeUser(viewer: { id: string; role: string }, targetUserId: string): Promise<boolean> {
  if (!can.isGuest(viewer.role) || viewer.id === targetUserId) return true;
  const shared = await prisma.boardMember.findFirst({
    where: { userId: targetUserId, board: { members: { some: { userId: viewer.id } } } },
    select: { boardId: true },
  });
  return !!shared;
}

/** Throws "forbidden" for guests: instance-wide actions (new boards, categories, import). */
export function requireInstanceUser(user: { role: string }): void {
  if (!can.useInstance(user.role)) throw new ActionError("forbidden");
}
