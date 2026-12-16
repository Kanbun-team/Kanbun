// Groups an identity provider manages over SCIM (docs/SCIM.md). A group does
// nothing by itself: an admin links it to boards (scim-group-actions.ts), and
// its members are then kept on those boards (group-boards.ts). Server-only.

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db-local";
import {
  ScimError,
  applyMemberOps,
  type FilterTerm,
  type GroupChange,
  type GroupFilterAttr,
  type NewGroup,
  type ScimGroupRow,
} from "@/lib/scim";
import { audit } from "@/server/audit";
import { announceBoardChanges, chunks, groupTransaction, syncGroupBoards } from "@/server/group-boards";

type Tx = Prisma.TransactionClient;

const ACTOR = null;
/** Names listed per audit entry; the counts are always complete. */
const AUDIT_NAMES = 20;

const keyOf = (name: string) => name.trim().toLowerCase();
const taken = (name: string) => new ScimError(409, `A group with the displayName "${name}" already exists.`, "uniqueness");
const missing = (id: string) => new ScimError(404, `Group ${id} not found.`);

const plain = { id: true, displayName: true, externalId: true, createdAt: true, updatedAt: true } satisfies Prisma.ScimGroupSelect;
const withMembers = {
  ...plain,
  members: { select: { user: { select: { id: true, username: true, displayName: true } } }, orderBy: { userId: "asc" } },
} satisfies Prisma.ScimGroupSelect;
/** Typed as if the members were always there; `toRow` checks. */
const select = (members: boolean) => (members ? withMembers : plain) as typeof withMembers;

interface Found extends Omit<ScimGroupRow, "members"> {
  members?: { user: { id: string; username: string; displayName: string | null } }[];
}
const toRow = ({ members, ...g }: Found): ScimGroupRow => ({
  ...g,
  ...(members ? { members: members.map(({ user: u }) => ({ id: u.id, name: u.displayName ?? u.username })) } : {}),
});

function whereOf(term: FilterTerm<GroupFilterAttr>): Prisma.ScimGroupWhereInput {
  const value = String(term.value);
  switch (term.attr) {
    case "id":
      return { id: value };
    case "externalId":
      return { externalId: value };
    case "displayName":
      return { displayNameKey: keyOf(value) };
    case "member":
      return { members: { some: { userId: value } } };
  }
}

export async function listScimGroups(
  filter: FilterTerm<GroupFilterAttr>[],
  page: { startIndex: number; count: number },
  members: boolean,
): Promise<{ total: number; rows: ScimGroupRow[] }> {
  const where: Prisma.ScimGroupWhereInput = { AND: filter.map(whereOf) };
  const [total, rows] = await Promise.all([
    prisma.scimGroup.count({ where }),
    page.count === 0
      ? []
      : prisma.scimGroup.findMany({
          where,
          select: select(members),
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          skip: page.startIndex - 1,
          take: page.count,
        }),
  ]);
  return { total, rows: rows.map(toRow) };
}

export async function getScimGroup(id: string, members = true): Promise<ScimGroupRow> {
  const group = await prisma.scimGroup.findUnique({ where: { id }, select: select(members) });
  if (!group) throw missing(id);
  return toRow(group);
}

/** Applies the member operations. Ids that are no user SCIM shows are left out, as are nested groups. */
async function changeMembers(tx: Tx, groupId: string, ops: GroupChange["members"]) {
  const before = (await tx.scimGroupMember.findMany({ where: { groupId }, select: { userId: true } })).map((m) => m.userId);
  const after = applyMemberOps(before, ops);
  const had = new Set(before);
  const removed = before.filter((id) => !after.has(id));
  const added: string[] = [];
  for (const ids of chunks([...after].filter((id) => !had.has(id)))) {
    const users = await tx.user.findMany({
      where: { id: { in: ids }, OR: [{ scim: { is: null } }, { scim: { is: { deletedAt: null } } }] },
      select: { id: true },
    });
    added.push(...users.map((u) => u.id));
  }
  for (const ids of chunks(removed)) await tx.scimGroupMember.deleteMany({ where: { groupId, userId: { in: ids } } });
  for (const ids of chunks(added)) await tx.scimGroupMember.createMany({ data: ids.map((userId) => ({ groupId, userId })) });
  return { added, removed };
}

async function usernames(ids: string[]): Promise<string[]> {
  const users = await prisma.user.findMany({ where: { id: { in: ids.slice(0, AUDIT_NAMES) } }, select: { username: true } });
  return users.map((u) => u.username).sort();
}

async function auditMembers(group: { id: string; displayName: string }, { added, removed }: { added: string[]; removed: string[] }) {
  if (!added.length && !removed.length) return;
  await audit({
    action: "scimGroup.members",
    actor: ACTOR,
    target: { type: "scimGroup", id: group.id, name: group.displayName },
    details: {
      ...(added.length ? { addedCount: added.length, added: await usernames(added) } : {}),
      ...(removed.length ? { removedCount: removed.length, removed: await usernames(removed) } : {}),
    },
  });
}

export async function createScimGroup(change: NewGroup): Promise<ScimGroupRow> {
  const name = change.displayName;
  const { group, members } = await groupTransaction(async (tx) => {
    if (await tx.scimGroup.findUnique({ where: { displayNameKey: keyOf(name) }, select: { id: true } })) throw taken(name);
    const group = await tx.scimGroup.create({
      data: { displayName: name, displayNameKey: keyOf(name), externalId: change.externalId },
    });
    // Not linked to any board yet, so nobody's boards change.
    return { group, members: await changeMembers(tx, group.id, change.members) };
  });
  await audit({ action: "scimGroup.create", actor: ACTOR, target: { type: "scimGroup", id: group.id, name } });
  await auditMembers(group, members);
  return getScimGroup(group.id);
}

/** PUT and PATCH: saves what the request mentions, then the boards of everyone who came or went. */
export async function changeScimGroup(id: string, change: GroupChange): Promise<void> {
  const { before, group, members, boards } = await groupTransaction(async (tx) => {
    const before = await tx.scimGroup.findUnique({ where: { id } });
    if (!before) throw missing(id);
    const name = change.displayName;
    if (name !== undefined && keyOf(name) !== before.displayNameKey) {
      if (await tx.scimGroup.findUnique({ where: { displayNameKey: keyOf(name) }, select: { id: true } })) throw taken(name);
    }
    const group = await tx.scimGroup.update({
      where: { id },
      data: {
        ...(name !== undefined ? { displayName: name, displayNameKey: keyOf(name) } : {}),
        ...(change.externalId !== undefined ? { externalId: change.externalId } : {}),
        updatedAt: new Date(),
      },
    });
    const members = await changeMembers(tx, id, change.members);
    const boards = await syncGroupBoards(tx, { userIds: [...members.added, ...members.removed] });
    return { before, group, members, boards };
  });
  if (before.displayName !== group.displayName) {
    await audit({
      action: "scimGroup.rename",
      actor: ACTOR,
      target: { type: "scimGroup", id, name: group.displayName },
      details: { from: before.displayName, to: group.displayName },
    });
  }
  await auditMembers(group, members);
  await announceBoardChanges(boards, ACTOR);
}

export async function deleteScimGroup(id: string): Promise<void> {
  const { group, boards } = await groupTransaction(async (tx) => {
    const group = await tx.scimGroup.findUnique({ where: { id }, include: { members: true, boards: true } });
    if (!group) throw missing(id);
    await tx.scimGroup.delete({ where: { id } });
    const boards = await syncGroupBoards(tx, { boardIds: group.boards.map((b) => b.boardId) });
    return { group, boards };
  });
  await audit({
    action: "scimGroup.delete",
    actor: ACTOR,
    target: { type: "scimGroup", id, name: group.displayName },
    details: { members: group.members.length, boards: group.boards.length },
  });
  await announceBoardChanges(boards, ACTOR);
}

/** Takes a user SCIM deleted out of every group, and so off the boards they were on through them. */
export async function leaveScimGroups(userId: string): Promise<void> {
  const boards = await groupTransaction(async (tx) => {
    const { count } = await tx.scimGroupMember.deleteMany({ where: { userId } });
    return count ? syncGroupBoards(tx, { userIds: [userId] }) : [];
  });
  await announceBoardChanges(boards, ACTOR);
}
