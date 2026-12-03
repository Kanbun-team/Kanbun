import { asAppRole, type Role } from "@/lib/labels";

// Who may do what. Instance roles live on User.role ("admin", "member" or
// "guest"); board roles on BoardMember.role ("owner", "member" or "observer").
// See docs/ROLES.md for the full matrix.

export function asRole(role: string): Role {
  return asAppRole(role);
}

export const can = {
  manageUsers(role: string): boolean {
    return asAppRole(role) === "admin";
  },
  accessAdmin(role: string): boolean {
    return asAppRole(role) === "admin";
  },
  isAdmin(role: string): boolean {
    return asAppRole(role) === "admin";
  },
  /** Guests only ever see the boards they were invited to. */
  isGuest(role: string): boolean {
    return asAppRole(role) === "guest";
  },
  /**
   * Instance-wide things outside a single board: creating boards and
   * categories, importing, the user directory. Not for guests.
   */
  useInstance(role: string): boolean {
    return asAppRole(role) !== "guest";
  },
};

export const BOARD_ROLES = ["owner", "member", "observer"] as const;
export type BoardRole = (typeof BOARD_ROLES)[number];

/** A guest's role on a board: never owner (owners manage members and settings). */
export const GUEST_BOARD_ROLES = ["member", "observer"] as const satisfies readonly BoardRole[];

/** Unknown or missing values read as "member", like rows from before roles existed. */
export function asBoardRole(role: string | null | undefined): BoardRole {
  return role === "owner" || role === "observer" ? role : "member";
}

export function isBoardOwner(role: BoardRole | string | undefined): boolean {
  return role === "owner";
}

/** Observers open the board and comment; everyone else on it can change cards. */
export function boardRoleCanEdit(role: BoardRole | "admin" | string): boolean {
  return role !== "observer";
}

/** Whether `role` may be given to a user with the instance role `userRole`. */
export function boardRoleAllowedFor(userRole: string, role: BoardRole): boolean {
  return !can.isGuest(userRole) || (GUEST_BOARD_ROLES as readonly string[]).includes(role);
}
