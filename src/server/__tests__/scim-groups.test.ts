import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createTestDb } from "./test-db";

// Groups over SCIM: the requests Okta, Entra ID and Authentik send, and the
// board members that follow from the boards an admin linked a group to.

const holder = vi.hoisted(() => ({
  db: null as unknown as PrismaClient,
  user: null as null | { id: string; username: string; role: string },
}));
vi.mock("@/lib/db-local", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db-local")>()),
  get prisma() {
    return holder.db;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));
vi.mock("@/auth", async () => {
  const { ActionError } = await import("@/lib/action-result");
  return {
    auth: async () => (holder.user ? { user: holder.user } : null),
    requireUser: async () => holder.user,
    requireRole: async (role: string) => {
      if (holder.user?.role !== role) throw new ActionError("forbidden");
      return holder.user;
    },
    refreshSession: async () => {},
  };
});

const { handleScim } = await import("@/server/scim-http");
const { setGroupBoardAction, removeGroupBoardAction } = await import("@/server/scim-group-actions");
const { removeBoardMemberAction, updateBoardMemberAction } = await import("@/server/tasks-actions");
const { adminUpdateUserAction } = await import("@/server/actions");
const { restoreTrashItem, trashBoard } = await import("@/server/trash");

const TOKEN = "scim-test-token-0123456789-0123456789";
let db: PrismaClient;
let cleanup: () => Promise<void>;
let admin: { id: string; username: string; role: string };

type Json = Record<string, unknown> & { id: string; members?: { value: string }[]; Resources: Json[]; totalResults: number };
async function call(method: string, path: string, body?: unknown) {
  const url = new URL(`https://kanbun.test/api/scim/v2${path}`);
  const res = await handleScim(
    url.pathname.replace("/api/scim/v2", "").split("/").filter(Boolean),
    new Request(url, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/scim+json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : null) as Json };
}
const patch = (id: string, ...Operations: unknown[]) => call("PATCH", `/Groups/${id}`, { Operations });
const form = (data: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(data)) f.set(k, v);
  return f;
};
const person = (username: string, role = "member") =>
  db.user.create({ data: { username, passwordHash: "$2a$x", displayName: username.toUpperCase(), role } });
const board = (name: string) => db.board.create({ data: { name } });
const group = async (displayName: string, ...ids: string[]) =>
  (await call("POST", "/Groups", { displayName, members: ids.map((value) => ({ value })) })).body.id;
const link = (groupId: string, boardId: string, role = "member") => setGroupBoardAction(form({ groupId, boardId, role }));
const inGroup = async (id: string) => (await call("GET", `/Groups/${id}`)).body.members!.map((m) => m.value).sort();
/** username -> role, with a star for people who are there through a group. */
const onBoard = async (boardId: string) =>
  Object.fromEntries(
    (await db.boardMember.findMany({ where: { boardId }, include: { user: true } })).map((m) => [
      m.user.username,
      m.role + (m.viaGroup ? "*" : ""),
    ]),
  );
const log = async () =>
  (await db.auditLog.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] })).map((a) => ({
    action: a.action,
    actor: a.actorName,
    details: JSON.parse(a.details) as Record<string, unknown>,
  }));

beforeAll(() => {
  ({ db, cleanup } = createTestDb());
  holder.db = db;
}, 60_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await cleanup();
});
beforeEach(async () => {
  vi.stubEnv("SCIM_TOKEN", TOKEN);
  vi.stubEnv("NEXTAUTH_URL", "https://kanbun.test");
  await db.scimGroup.deleteMany();
  await db.trashItem.deleteMany();
  await db.board.deleteMany();
  await db.user.deleteMany();
  admin = await person("root", "admin");
  holder.user = admin;
  await db.auditLog.deleteMany();
});

describe("groups endpoint", () => {
  it("creates, finds, replaces and deletes a group", async () => {
    const [ann, bob] = [await person("ann"), await person("bob")];
    const created = await call("POST", "/Groups", {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
      displayName: "Design Team",
      externalId: "ext-1",
      members: [{ value: ann.id, display: "x" }, { value: "nobody" }],
    });
    expect(created.status).toBe(201);
    const { id } = created.body;
    expect(created.headers.get("location")).toBe(`https://kanbun.test/api/scim/v2/Groups/${id}`);
    expect(created.body).toMatchObject({
      displayName: "Design Team",
      externalId: "ext-1",
      members: [{ value: ann.id, display: "ANN", type: "User", $ref: `https://kanbun.test/api/scim/v2/Users/${ann.id}` }],
      meta: { resourceType: "Group" },
    });
    // Names are unique ignoring case, also after a rename.
    expect((await call("POST", "/Groups", { displayName: "design team" })).body).toMatchObject({ status: "409", scimType: "uniqueness" });
    const other = await group("Ops");
    expect((await patch(other, { op: "replace", value: { displayName: "DESIGN TEAM" } })).status).toBe(409);

    const find = (filter: string, more = "") => call("GET", `/Groups?filter=${encodeURIComponent(filter)}${more}`);
    expect((await find('displayName eq "design TEAM"')).body.Resources.map((g) => g.id)).toEqual([id]);
    expect((await find('externalId eq "ext-1"')).body.totalResults).toBe(1);
    expect((await find(`id eq "${id}" and members eq "${ann.id}"`)).body.totalResults).toBe(1);
    expect((await find(`id eq "${id}" and members.value eq "${bob.id}"`)).body.totalResults).toBe(0);
    expect((await find('displayName sw "D"')).body).toMatchObject({ scimType: "invalidFilter" });
    expect((await find('displayName eq "Design Team"', "&excludedAttributes=members")).body.Resources[0]).not.toHaveProperty("members");
    expect((await call("GET", "/Groups?count=1&startIndex=2")).body).toMatchObject({ totalResults: 2, itemsPerPage: 1 });

    const put = await call("PUT", `/Groups/${id}`, { displayName: "Design", members: [{ value: bob.id }] });
    expect(put.body).toMatchObject({ displayName: "Design", members: [{ value: bob.id }] });
    // Members that are not mentioned stay.
    expect((await call("PUT", `/Groups/${id}`, { displayName: "Design" })).body.members).toHaveLength(1);

    expect((await call("DELETE", `/Groups/${id}`)).status).toBe(204);
    for (const method of ["GET", "DELETE"]) expect((await call(method, `/Groups/${id}`)).status).toBe(404);
    expect((await patch(id, { op: "add", path: "members", value: [] })).status).toBe(404);
    expect((await log()).map((a) => a.action)).toEqual([
      "scimGroup.create",
      "scimGroup.members",
      "scimGroup.create",
      "scimGroup.rename",
      "scimGroup.members",
      "scimGroup.delete",
    ]);
  });

  it("understands the member changes of each identity provider", async () => {
    const people = [];
    for (const n of ["ann", "bob", "cid"]) people.push((await person(n)).id);
    const [ann, bob, cid] = people;
    const id = await group("Team");
    // Authentik: one operation per member.
    const res = await patch(id, ...people.map((value) => ({ op: "add", path: "members", value: [{ value }] })));
    expect(res).toMatchObject({ status: 204, body: null });
    expect(await inGroup(id)).toEqual([...people].sort());
    // Okta and Authentik remove with a filter in the path.
    await patch(id, { op: "remove", path: `members[value eq "${ann}"]` });
    expect(await inGroup(id)).toEqual([bob, cid].sort());
    // Entra ID names them in the value.
    await patch(id, { op: "Remove", path: "members", value: [{ $ref: null, value: bob }] }, { op: "Add", path: "members", value: [{ $ref: null, value: ann }] });
    expect(await inGroup(id)).toEqual([ann, cid].sort());
    // Okta renames with the id in the value, and can replace the whole list.
    await patch(id, { op: "replace", value: { id, displayName: "Team 2" } }, { op: "replace", path: "members", value: [{ value: bob }] });
    expect((await call("GET", `/Groups/${id}`)).body).toMatchObject({ displayName: "Team 2", members: [{ value: bob }] });
    await patch(id, { op: "remove", path: "members" });
    expect(await inGroup(id)).toEqual([]);
  });

  it("takes more than a hundred operations", async () => {
    await db.user.createMany({ data: Array.from({ length: 700 }, (_, i) => ({ id: `u${i}`, username: `u${i}`, passwordHash: "x" })) });
    const id = await group("Everyone");
    const b = await board("Hall");
    await link(id, b.id, "observer");
    const ops = Array.from({ length: 700 }, (_, i) => ({ op: "add", path: "members", value: [{ value: `u${i}` }] }));
    expect((await patch(id, ...ops)).status).toBe(204);
    expect(await db.boardMember.count({ where: { boardId: b.id, viaGroup: true, role: "observer" } })).toBe(700);
  }, 60_000);
});

describe("boards of a group", () => {
  it("adds and removes people as the group changes, and leaves the others alone", async () => {
    const [ann, bob, cid] = [await person("ann"), await person("bob", "guest"), await person("cid")];
    const b = await board("Website");
    await db.boardMember.createMany({ data: [{ boardId: b.id, userId: ann.id, role: "observer" }] });
    const id = await group("Web", ann.id, bob.id);
    expect(await onBoard(b.id)).toEqual({ ann: "observer" });
    await db.auditLog.deleteMany();

    expect(await link(id, b.id, "owner")).toMatchObject({ ok: true });
    // Added by hand: keeps the role. A guest is never an owner.
    expect(await onBoard(b.id)).toEqual({ ann: "observer", bob: "member*" });
    expect(await log()).toEqual([
      { action: "scimGroup.boardAdd", actor: "root", details: { group: "Web", role: "owner" } },
      { action: "board.guestInvite", actor: "root", details: { user: "bob", role: "member", via: "group" } },
    ]);

    await patch(id, { op: "add", path: "members", value: [{ value: cid.id }] });
    expect(await onBoard(b.id)).toEqual({ ann: "observer", bob: "member*", cid: "owner*" });
    expect((await log()).at(-1)).toEqual({ action: "board.memberAdd", actor: null, details: { user: "cid", role: "owner", via: "group" } });

    await link(id, b.id, "observer");
    expect(await onBoard(b.id)).toEqual({ ann: "observer", bob: "observer*", cid: "observer*" });
    await patch(id, { op: "replace", path: "members", value: [{ value: cid.id }] });
    expect(await onBoard(b.id)).toEqual({ ann: "observer", cid: "observer*" });

    await removeGroupBoardAction(form({ groupId: id, boardId: b.id }));
    expect(await onBoard(b.id)).toEqual({ ann: "observer" });
  });

  it("gives the highest role of several groups and keeps people while one of them remains", async () => {
    const ann = await person("ann");
    const b = await board("Website");
    const [staff, leads] = [await group("Staff", ann.id), await group("Leads", ann.id)];
    await link(staff, b.id, "observer");
    await link(leads, b.id, "owner");
    expect(await onBoard(b.id)).toEqual({ ann: "owner*" });
    await patch(leads, { op: "remove", path: `members[value eq "${ann.id}"]` });
    expect(await onBoard(b.id)).toEqual({ ann: "observer*" });
    await call("DELETE", `/Groups/${staff}`);
    expect(await onBoard(b.id)).toEqual({});
  });

  it("leaves nobody behind when two groups lose someone at once", async () => {
    const ann = await person("ann");
    const b = await board("Website");
    const ids = [await group("A", ann.id), await group("B", ann.id)];
    for (const id of ids) await link(id, b.id);
    const done = await Promise.all(ids.map((id) => patch(id, { op: "remove", path: "members", value: [{ value: ann.id }] })));
    expect(done.map((r) => r.status)).toEqual([204, 204]);
    expect(await onBoard(b.id)).toEqual({});
  });

  it("follows the instance role and takes deleted users out of their groups", async () => {
    const created = await call("POST", "/Users", { userName: "ann", displayName: "Ann" });
    const ann = created.body.id;
    const b = await board("Website");
    const id = await group("Web", ann);
    await link(id, b.id, "owner");
    await adminUpdateUserAction(form({ userId: ann, role: "guest" }));
    expect(await onBoard(b.id)).toEqual({ ann: "member*" });
    await adminUpdateUserAction(form({ userId: ann, role: "member" }));
    expect(await onBoard(b.id)).toEqual({ ann: "owner*" });

    expect((await call("DELETE", `/Users/${ann}`)).status).toBe(204);
    expect(await onBoard(b.id)).toEqual({});
    // A deleted user can not be put back into a group.
    await patch(id, { op: "add", path: "members", value: [{ value: ann }] });
    expect(await inGroup(id)).toEqual([]);
  });

  it("is for admins only, and board owners can not change people a group manages", async () => {
    const [ann, owner] = [await person("ann"), await person("owner")];
    const b = await board("Website");
    await db.boardMember.create({ data: { boardId: b.id, userId: owner.id, role: "owner" } });
    const id = await group("Web", ann.id);
    await link(id, b.id);

    holder.user = owner;
    expect(await link(id, b.id, "owner")).toEqual({ ok: false, error: "forbidden" });
    expect(await removeGroupBoardAction(form({ groupId: id, boardId: b.id }))).toEqual({ ok: false, error: "forbidden" });
    const target = { boardId: b.id, userId: ann.id };
    expect(await updateBoardMemberAction(form({ ...target, role: "owner" }))).toEqual({ ok: false, error: "groupMember" });
    expect(await removeBoardMemberAction(form(target))).toEqual({ ok: false, error: "groupMember" });
    expect(await onBoard(b.id)).toEqual({ owner: "owner", ann: "member*" });
  });

  it("survives the trash, with whoever is in the group by then", async () => {
    const [ann, bob, cid] = [await person("ann"), await person("bob"), await person("cid")];
    const b = await board("Website");
    await db.boardMember.create({ data: { boardId: b.id, userId: cid.id } });
    const [kept, gone] = [await group("Web", ann.id), await group("Old", bob.id)];
    await link(kept, b.id);
    await link(gone, b.id);
    await trashBoard(b.id, admin.id);
    await call("PUT", `/Groups/${kept}`, { displayName: "Web", members: [{ value: bob.id }] });
    await call("DELETE", `/Groups/${gone}`);
    await restoreTrashItem(await db.trashItem.findFirstOrThrow());
    expect(await onBoard(b.id)).toEqual({ cid: "member", bob: "member*" });
    expect(await db.scimGroupBoard.count({ where: { boardId: b.id } })).toBe(1);
  });
});
