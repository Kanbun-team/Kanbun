// Keeps board members in step with the SCIM groups their board is linked to
// (docs/SCIM.md). A group only manages the BoardMember rows it added itself
// (`viaGroup`); people added by hand keep their place and role. Server-only.

import type { Prisma } from "@prisma/client";
import { isKnownRequestError, prisma } from "@/lib/db-local";
import { asBoardRole, boardRoleAllowedFor, can, type BoardRole } from "@/lib/permissions";
import { publishBoardList, publishUser } from "@/lib/realtime";
import { audit } from "@/server/audit";

type Tx = Prisma.TransactionClient;
type Actor = { id: string; name: string } | null;

interface Person {
  id: string;
  username: string;
  role: string;
}
export interface BoardChange {
  kind: "add" | "role" | "remove";
  board: { id: string; name: string };
  user: Person;
  from?: BoardRole;
  role: BoardRole;
}

const RANK: Record<BoardRole, number> = { observer: 0, member: 1, owner: 2 };
/** Ids per query, below SQLite's and PostgreSQL's parameter limits. */
export const ID_CHUNK = 500;
const ATTEMPTS = 5;

export function chunks<T>(list: T[], size = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Runs a change to groups and the board members that follow from it as one
 * serializable transaction, again when another one got in its way. Without
 * that, two requests that each take a person out of one of two groups could
 * both still see the other group and leave them on the board.
 */
export async function groupTransaction<T>(run: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(run, { isolationLevel: "Serializable", maxWait: 15_000, timeout: 60_000 });
    } catch (err) {
      // P2034: write conflict or deadlock. P2002: the same row added at the same time.
      const retry = isKnownRequestError(err) && (err.code === "P2034" || err.code === "P2002");
      if (!retry || attempt >= ATTEMPTS) throw err;
      await new Promise((done) => setTimeout(done, attempt * 20 + Math.random() * 30));
    }
  }
}

/**
 * Brings the board members of these users (on every board) or of these boards
 * (every user) in line with the groups. Returns what changed, for
 * `announceBoardChanges` once the transaction is through.
 */
export async function syncGroupBoards(tx: Tx, scope: { userIds: string[] } | { boardIds: string[] }): Promise<BoardChange[]> {
  const changes: BoardChange[] = [];
  const byUser = "userIds" in scope;
  for (const ids of chunks([...new Set(byUser ? scope.userIds : scope.boardIds)])) {
    changes.push(...(await syncChunk(tx, byUser ? { userId: { in: ids } } : { boardId: { in: ids } })));
  }
  return changes;
}

async function syncChunk(tx: Tx, scope: { userId?: { in: string[] }; boardId?: { in: string[] } }): Promise<BoardChange[]> {
  const user = { select: { id: true, username: true, role: true } } as const;
  const board = { select: { id: true, name: true } } as const;
  const links = await tx.scimGroupBoard.findMany({
    where: scope.boardId ? { boardId: scope.boardId } : { group: { members: { some: { userId: scope.userId } } } },
    select: {
      role: true,
      board,
      group: { select: { members: { where: scope.userId ? { userId: scope.userId } : {}, select: { user } } } },
    },
  });
  const rows = await tx.boardMember.findMany({
    where: scope,
    select: { boardId: true, userId: true, role: true, viaGroup: true, user, board },
  });

  const keyOf = (boardId: string, userId: string) => `${boardId} ${userId}`;
  const wanted = new Map<string, { board: BoardChange["board"]; user: Person; role: BoardRole }>();
  for (const link of links) {
    for (const member of link.group.members) {
      let role = asBoardRole(link.role);
      // Guests are members or observers, never owners (docs/ROLES.md).
      if (!boardRoleAllowedFor(member.user.role, role)) role = "member";
      const key = keyOf(link.board.id, member.user.id);
      const other = wanted.get(key);
      if (!other || RANK[role] > RANK[other.role]) wanted.set(key, { board: link.board, user: member.user, role });
    }
  }

  const changes: BoardChange[] = [];
  for (const row of rows) {
    const key = keyOf(row.boardId, row.userId);
    const want = wanted.get(key);
    wanted.delete(key);
    if (!row.viaGroup) continue;
    const from = asBoardRole(row.role);
    const where = { boardId_userId: { boardId: row.boardId, userId: row.userId } };
    if (!want) {
      await tx.boardMember.delete({ where });
      changes.push({ kind: "remove", board: row.board, user: row.user, role: from });
    } else if (want.role !== from) {
      await tx.boardMember.update({ where, data: { role: want.role } });
      changes.push({ kind: "role", board: row.board, user: row.user, from, role: want.role });
    }
  }
  const add = [...wanted.values()];
  for (const part of chunks(add, 200)) {
    await tx.boardMember.createMany({
      data: part.map((w) => ({ boardId: w.board.id, userId: w.user.id, role: w.role, viaGroup: true })),
    });
  }
  return [...changes, ...add.map((w): BoardChange => ({ kind: "add", ...w }))];
}

const ACTIONS = { add: "board.memberAdd", role: "board.memberRole", remove: "board.memberRemove" } as const;

/** The audit entries and live updates of changes that are already saved. */
export async function announceBoardChanges(changes: BoardChange[], actor: Actor): Promise<void> {
  if (changes.length === 0) return;
  for (const c of changes) {
    await audit({
      action: c.kind === "add" && can.isGuest(c.user.role) ? "board.guestInvite" : ACTIONS[c.kind],
      actor,
      target: { type: "board", id: c.board.id, name: c.board.name },
      details: {
        user: c.user.username,
        ...(c.kind === "role" ? { from: c.from, to: c.role } : { role: c.role }),
        via: "group",
      },
    });
  }
  for (const id of new Set(changes.filter((c) => c.kind === "add").map((c) => c.user.id))) publishUser(id);
  publishBoardList();
}

/** For a person whose instance role changed: a guest can not own a board, others can. */
export async function syncUserGroupBoards(userId: string, actor: Actor): Promise<void> {
  if ((await prisma.scimGroupMember.count({ where: { userId } })) === 0) return;
  await announceBoardChanges(await groupTransaction((tx) => syncGroupBoards(tx, { userIds: [userId] })), actor);
}
