// Users managed by an identity provider over SCIM (docs/SCIM.md): finding,
// creating, changing and deactivating them. The wire format is in
// src/lib/scim.ts, HTTP in src/server/scim-http.ts. Server-only.
//
// What the IdP sent is kept in ScimUser, apart from the User fields that
// people edit themselves. A value only reaches the User when the IdP changes
// it, so a full sync does not undo a display name chosen in Settings.

import type { Prisma } from "@prisma/client";
import { isKnownRequestError, prisma } from "@/lib/db-local";
import { asAppRole } from "@/lib/labels";
import { NO_PASSWORD_HASH } from "@/lib/password";
import {
  ScimError,
  applyPatch,
  scimConfig,
  shownName,
  type FilterTerm,
  type ScimAttrs,
  type ScimConfig,
  type ScimUserRow,
} from "@/lib/scim";
import { SSO_PROVIDER_ID, baseUsername, usernameCandidates, type SsoClaims } from "@/lib/sso";
import { audit } from "@/server/audit";
import { leaveScimGroups } from "@/server/scim-groups";
import { afterRoleChange } from "@/server/user-role";

/** Who the audit log names for what the identity provider does. */
const ACTOR = null;
const VIA = { via: "scim" } as const;

const userSelect = {
  id: true,
  username: true,
  displayName: true,
  email: true,
  role: true,
  deactivatedAt: true,
  createdAt: true,
  updatedAt: true,
  scim: true,
} satisfies Prisma.UserSelect;
type UserRow = Prisma.UserGetPayload<{ select: typeof userSelect }>;

/** Users a SCIM client can see: everyone except those it deleted. */
const VISIBLE: Prisma.UserWhereInput = { OR: [{ scim: { is: null } }, { scim: { is: { deletedAt: null } } }] };

const keyOf = (userName: string) => userName.trim().toLowerCase();

function toRow(u: UserRow): ScimUserRow {
  const s = u.scim;
  return {
    id: u.id,
    userName: s?.userName ?? u.username,
    externalId: s?.externalId ?? null,
    displayName: s ? s.displayName : u.displayName,
    givenName: s?.givenName ?? null,
    familyName: s?.familyName ?? null,
    // Only an address the IdP sent: the one in Settings was typed by the user.
    email: s?.email ?? null,
    active: !u.deactivatedAt,
    role: asAppRole(u.role),
    createdAt: u.createdAt,
    updatedAt: s && s.updatedAt > u.updatedAt ? s.updatedAt : u.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Finding users
// ---------------------------------------------------------------------------

/**
 * The account a userName stands for when SCIM does not manage one with that
 * name yet, so that people who were here before SCIM are taken over instead
 * of duplicated: the same Kanbun username; else, for an email address, the
 * one account linked to it through single sign-on; else, with
 * SCIM_MATCH_EMAIL, the one account with that address in Settings.
 */
async function unmanagedMatch(userName: string, config: ScimConfig): Promise<string | null> {
  const key = keyOf(userName);
  const byName = await prisma.user.findFirst({ where: { username: key, scim: { is: null } }, select: { id: true } });
  if (byName) return byName.id;
  if (!key.includes("@")) return null;
  // Also an account taken over without the IdP ever naming it: its userName is
  // still the Kanbun username, and this address has to keep finding it.
  const free: Prisma.UserWhereInput = {
    OR: [{ scim: { is: null } }, { scim: { is: { deletedAt: null, NOT: { userName: { contains: "@" } } } } }],
  };
  const linked = await prisma.user.findMany({
    where: { ...free, identities: { some: { provider: SSO_PROVIDER_ID, email: key } } },
    select: { id: true },
    take: 2,
  });
  if (linked.length) return linked.length === 1 ? linked[0].id : null;
  if (!config.matchEmail) return null;
  // Stored as typed, and SQLite compares case-sensitively, so compare here.
  const withEmail = await prisma.user.findMany({ where: { ...free, email: { not: null } }, select: { id: true, email: true } });
  const same = withEmail.filter((u) => keyOf(u.email!) === key);
  return same.length === 1 ? same[0].id : null;
}

async function whereOf(term: FilterTerm, config: ScimConfig): Promise<Prisma.UserWhereInput> {
  const value = String(term.value);
  switch (term.attr) {
    case "id":
      return { id: value };
    case "externalId":
      return { scim: { is: { externalId: value } } };
    case "email":
      return { scim: { is: { email: keyOf(value) } } };
    case "displayName":
      return { OR: [{ scim: { is: { displayName: value } } }, { scim: { is: null }, displayName: value }] };
    case "active":
      return { deactivatedAt: term.value ? null : { not: null } };
    case "userName": {
      const managed = await prisma.scimUser.findUnique({ where: { userNameKey: keyOf(value) }, select: { userId: true } });
      return { id: managed?.userId ?? (await unmanagedMatch(value, config)) ?? "" };
    }
  }
}

export async function listScimUsers(
  filter: FilterTerm[],
  page: { startIndex: number; count: number },
  config: ScimConfig,
): Promise<{ total: number; rows: ScimUserRow[] }> {
  const where: Prisma.UserWhereInput = { AND: [VISIBLE, ...(await Promise.all(filter.map((t) => whereOf(t, config))))] };
  const [total, rows] = await Promise.all([
    prisma.user.count({ where }),
    page.count === 0
      ? []
      : prisma.user.findMany({
          where,
          select: userSelect,
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          skip: page.startIndex - 1,
          take: page.count,
        }),
  ]);
  // An account found by an address is shown under it: clients compare the
  // userName they get back with the one they asked for.
  const asked = filter.find((t) => t.attr === "userName")?.value;
  return {
    total,
    rows: rows.map((u) => {
      const row = toRow(u);
      return typeof asked === "string" && keyOf(row.userName) !== keyOf(asked) ? { ...row, userName: asked } : row;
    }),
  };
}

async function load(id: string): Promise<UserRow> {
  const user = await prisma.user.findFirst({ where: { id, ...VISIBLE }, select: userSelect });
  if (!user) throw new ScimError(404, `User ${id} not found.`);
  return user;
}

export async function getScimUser(id: string): Promise<ScimUserRow> {
  return toRow(await load(id));
}

// ---------------------------------------------------------------------------
// Changing users
// ---------------------------------------------------------------------------

const taken = (userName: string) => new ScimError(409, `A user with the userName "${userName}" already exists.`, "uniqueness");

const scimData = (a: ScimAttrs) => ({
  userName: a.userName,
  userNameKey: keyOf(a.userName),
  externalId: a.externalId,
  displayName: a.displayName,
  givenName: a.givenName,
  familyName: a.familyName,
  email: a.email,
});

/** Saves `next` on an existing user, adopting it when SCIM did not manage it yet. */
async function save(user: UserRow, next: ScimAttrs): Promise<ScimUserRow> {
  const before = user.scim;
  const data: Prisma.UserUpdateInput = {};

  const name = shownName(next);
  if (before ? name !== shownName(before) : name !== user.displayName && !!(next.displayName || next.givenName || next.familyName)) {
    data.displayName = name;
  }
  if (next.email !== (before?.email ?? null)) {
    if (next.email) data.email = next.email;
    // The IdP dropped its address: one typed in Settings since then stays.
    else if (user.email && keyOf(user.email) === before?.email) data.email = null;
  }
  const wasActive = !user.deactivatedAt;
  const active = next.active ?? wasActive;
  if (active !== wasActive) {
    data.deactivatedAt = active ? null : new Date();
    if (!active) data.sessionVersion = { increment: 1 };
  }
  const role = next.role ?? asAppRole(user.role);
  if (role !== asAppRole(user.role)) data.role = role;

  const losesAdmin = user.role === "admin" && wasActive && (!active || role !== "admin");
  const updated = await prisma
    .$transaction(async (tx) => {
      if (losesAdmin && (await tx.user.count({ where: { role: "admin", deactivatedAt: null, id: { not: user.id } } })) === 0) {
        throw new ScimError(403, "This is the last active admin, who can not be deactivated or lose the admin role.");
      }
      await tx.scimUser.upsert({
        where: { userId: user.id },
        create: { userId: user.id, ...scimData(next) },
        update: { ...scimData(next), deletedAt: null },
      });
      return tx.user.update({ where: { id: user.id }, data, select: userSelect });
    })
    .catch((err) => {
      if (isKnownRequestError(err) && err.code === "P2002") throw taken(next.userName);
      if (isKnownRequestError(err) && err.code === "P2025") throw new ScimError(404, `User ${user.id} not found.`);
      throw err;
    });

  const target = { type: "user", id: user.id, name: user.username };
  if (!before) await audit({ action: "scim.link", actor: ACTOR, target, details: { userName: next.userName } });
  if (active !== wasActive) {
    await audit({ action: active ? "user.activate" : "user.deactivate", actor: ACTOR, target, details: { ...VIA } });
  }
  await afterRoleChange(updated, user.role, ACTOR, VIA);
  return toRow(updated);
}

export async function createScimUser(attrs: ScimAttrs, config: ScimConfig): Promise<ScimUserRow> {
  const existing = await prisma.scimUser.findUnique({ where: { userNameKey: keyOf(attrs.userName) } });
  if (existing?.deletedAt) {
    // Came back after a SCIM delete: the same account, with its history.
    const user = await prisma.user.findUniqueOrThrow({ where: { id: existing.userId }, select: userSelect });
    return save(user, { ...attrs, active: attrs.active ?? true });
  }
  // An unmanaged account is taken over with PUT or PATCH after the client
  // found it by userName, as for any user that already exists.
  if (existing || (await unmanagedMatch(attrs.userName, config))) throw taken(attrs.userName);

  const base = baseUsername({ username: attrs.userName.split("@")[0], email: attrs.email });
  for (const username of usernameCandidates(base)) {
    if (await prisma.user.findUnique({ where: { username }, select: { id: true } })) continue;
    let user: UserRow;
    try {
      user = await prisma.user.create({
        data: {
          username,
          passwordHash: NO_PASSWORD_HASH,
          displayName: shownName(attrs),
          email: attrs.email,
          role: attrs.role ?? "member",
          deactivatedAt: attrs.active === false ? new Date() : null,
          scim: { create: scimData(attrs) },
        },
        select: userSelect,
      });
    } catch (err) {
      if (!isKnownRequestError(err) || err.code !== "P2002") throw err;
      // Two requests at once: either for the same person, or only for the same username.
      if (await prisma.scimUser.findUnique({ where: { userNameKey: keyOf(attrs.userName) } })) throw taken(attrs.userName);
      continue;
    }
    await audit({
      action: "user.create",
      actor: ACTOR,
      target: { type: "user", id: user.id, name: user.username },
      details: { ...VIA, role: user.role, userName: attrs.userName, ...(user.deactivatedAt ? { active: false } : {}) },
    });
    return toRow(user);
  }
  throw new ScimError(409, `No free username for "${attrs.userName}".`, "uniqueness");
}

export async function replaceScimUser(id: string, attrs: ScimAttrs): Promise<ScimUserRow> {
  return save(await load(id), attrs);
}

export async function patchScimUser(id: string, body: unknown): Promise<ScimUserRow> {
  const user = await load(id);
  return save(user, applyPatch(toRow(user), body));
}

/**
 * Deactivates the account, hides it from SCIM and takes it out of its groups. It is never removed: their
 * cards, comments and history stay, and an admin can delete it in Kanbun.
 */
export async function deleteScimUser(id: string): Promise<void> {
  const user = await load(id);
  const { active: _active, role: _role, ...current } = toRow(user);
  void _active;
  void _role;
  await save(user, { ...current, active: false });
  await prisma.scimUser.updateMany({ where: { userId: id }, data: { deletedAt: new Date() } });
  await leaveScimGroups(id);
}

// ---------------------------------------------------------------------------
// Single sign-on
// ---------------------------------------------------------------------------

/**
 * The SCIM users a first single sign-on belongs to, so provisioned people can
 * sign in without linking anything. Only values the IdP itself sent count:
 * its subject equal to the externalId; else an email equal to the SCIM email
 * or userName, verified or, with SCIM_TRUST_EMAIL, not mentioned as
 * unverified; else, with OIDC_MATCH_USERNAME, preferred_username equal to the
 * userName. Deleted ones are included so that they are refused.
 */
export async function scimSsoMatches(
  claims: SsoClaims,
  opts: { emailStated: boolean; matchUsername: boolean },
): Promise<string[]> {
  const config = scimConfig();
  if (!config) return [];
  const find = async (where: Prisma.ScimUserWhereInput) =>
    (await prisma.scimUser.findMany({ where, select: { userId: true }, take: 2 })).map((s) => s.userId);

  const bySubject = await find({ externalId: claims.subject });
  if (bySubject.length) return bySubject;
  if (claims.email && (claims.emailVerified || (config.trustEmail && !opts.emailStated))) {
    const byEmail = await find({ OR: [{ email: claims.email }, { userNameKey: claims.email }] });
    if (byEmail.length) return byEmail;
  }
  return opts.matchUsername && claims.username ? find({ userNameKey: keyOf(claims.username) }) : [];
}
