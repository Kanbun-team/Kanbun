import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createTestDb } from "./test-db";

// SCIM provisioning on the server: the endpoint's authentication, the user
// life cycle an identity provider drives, taking over existing accounts, the
// audit log, and the first single sign-on of a provisioned user.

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
vi.mock("@/auth", () => ({
  auth: async () => (holder.user ? { user: holder.user } : null),
  requireUser: async () => holder.user,
  requireRole: async () => holder.user,
  refreshSession: async () => {},
}));

const { handleScim } = await import("@/server/scim-http");
const { handleSsoSignIn } = await import("@/server/sso");
const { adminSetUserActiveAction } = await import("@/server/actions");

const TOKEN = "scim-test-token-0123456789-0123456789";
let db: PrismaClient;
let cleanup: () => Promise<void>;
let client = 0;

type Json = Record<string, unknown> & { id: string; Resources: Json[]; totalResults: number };
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const url = new URL(`https://kanbun.test/api/scim/v2${path}`);
  const res = await handleScim(
    url.pathname.replace("/api/scim/v2", "").split("/").filter(Boolean),
    new Request(url, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/scim+json", "x-forwarded-for": `10.1.0.${client}`, ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : null) as Json };
}
const find = (userName: string) => call("GET", `/Users?filter=${encodeURIComponent(`userName eq "${userName}"`)}`);
const patch = (id: string, ...Operations: unknown[]) => call("PATCH", `/Users/${id}`, { Operations });
const ada = {
  schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
  userName: "Ada.Lovelace@example.com",
  externalId: "ext-ada",
  displayName: "Ada Lovelace",
  emails: [{ value: "ada.lovelace@example.com", type: "work", primary: true }],
  active: true,
};
const actions = async () => (await db.auditLog.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] })).map((a) => a.action);
const local = (username: string, more: object = {}) =>
  db.user.create({ data: { username, passwordHash: "$2a$x", displayName: username, ...more } });

beforeAll(() => {
  ({ db, cleanup } = createTestDb());
  holder.db = db;
}, 60_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await cleanup();
});
beforeEach(async () => {
  client += 1;
  vi.unstubAllEnvs();
  vi.stubEnv("SCIM_TOKEN", TOKEN);
  vi.stubEnv("NEXTAUTH_URL", "https://kanbun.test");
  await db.auditLog.deleteMany();
  await db.board.deleteMany();
  await db.user.deleteMany();
});

describe("endpoint", () => {
  it("is off without a token and refuses a wrong one", async () => {
    vi.stubEnv("SCIM_TOKEN", "");
    expect((await call("GET", "/Users")).status).toBe(404);
    vi.stubEnv("SCIM_TOKEN", TOKEN);
    const wrong = await call("GET", "/Users", undefined, { authorization: "Bearer nope" });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toMatchObject({ schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"], status: "401" });
    for (let i = 0; i < 30; i++) await call("GET", "/Users", undefined, { authorization: "Bearer nope" });
    expect((await call("GET", "/Users", undefined, { authorization: "Bearer nope" })).status).toBe(429);
    // The right token still works from the same address.
    expect((await call("GET", "/Users")).status).toBe(200);
  });

  it("describes itself", async () => {
    const config = await call("GET", "/ServiceProviderConfig");
    expect(config.headers.get("content-type")).toContain("application/scim+json");
    expect(config.body).toMatchObject({ patch: { supported: true }, filter: { supported: true }, bulk: { supported: false } });
    expect((await call("GET", "/ResourceTypes")).body.Resources.map((r) => r.id)).toEqual(["User", "Group"]);
    expect((await call("GET", "/Schemas/urn:ietf:params:scim:schemas:core:2.0:User")).body.name).toBe("User");
    expect((await call("GET", "/Bulk")).status).toBe(404);
    expect((await call("DELETE", "/Users")).status).toBe(405);
    expect((await call("POST", "/Users", "{")).body).toMatchObject({ status: "400", scimType: "invalidSyntax" });
    expect((await call("POST", "/Users", ada, { "content-type": "text/plain" })).status).toBe(415);
  });
});

describe("life cycle", () => {
  it("creates, finds, changes, deactivates and brings back a user", async () => {
    expect((await find(ada.userName)).body).toMatchObject({ totalResults: 0, Resources: [] });
    const created = await call("POST", "/Users", ada);
    expect(created.status).toBe(201);
    const { id } = created.body;
    expect(created.headers.get("location")).toBe(`https://kanbun.test/api/scim/v2/Users/${id}`);
    expect(created.body).toMatchObject({ userName: ada.userName, externalId: "ext-ada", active: true, emails: ada.emails, roles: [{ value: "member" }] });
    const row = await db.user.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ username: "ada.lovelace", displayName: "Ada Lovelace", email: "ada.lovelace@example.com", role: "member" });
    expect(row.passwordHash.startsWith("$2")).toBe(false);

    expect((await find("ADA.lovelace@example.com")).body.Resources.map((u) => u.id)).toEqual([id]);
    expect(await call("POST", "/Users", { ...ada, userName: ada.userName.toUpperCase() })).toMatchObject({ status: 409, body: { scimType: "uniqueness" } });

    const off = await patch(id, { op: "Replace", path: "active", value: "False" });
    expect(off.body.active).toBe(false);
    const gone = await db.user.findUniqueOrThrow({ where: { id } });
    expect(gone.deactivatedAt).not.toBeNull();
    expect(gone.sessionVersion).toBe(row.sessionVersion + 1);
    // Saying it again changes nothing.
    await patch(id, { op: "Replace", path: "active", value: "False" });
    expect((await call("PUT", `/Users/${id}`, ada)).body.active).toBe(true);

    expect(await actions()).toEqual(["user.create", "user.deactivate", "user.activate"]);
    const entry = await db.auditLog.findFirstOrThrow({ where: { action: "user.deactivate" } });
    expect(entry).toMatchObject({ actorId: null, targetName: "ada.lovelace" });
    expect(JSON.parse(entry.details)).toEqual({ via: "scim" });
  });

  it("keeps the account on DELETE, hides it, and revives it under the same userName", async () => {
    const { id } = (await call("POST", "/Users", ada)).body;
    expect((await call("DELETE", `/Users/${id}`)).status).toBe(204);
    expect((await call("GET", `/Users/${id}`)).status).toBe(404);
    expect((await call("DELETE", `/Users/${id}`)).status).toBe(404);
    expect((await find(ada.userName)).body.totalResults).toBe(0);
    expect((await call("GET", "/Users")).body.totalResults).toBe(0);
    expect((await db.user.findUniqueOrThrow({ where: { id } })).deactivatedAt).not.toBeNull();

    const back = await call("POST", "/Users", { ...ada, displayName: "Countess" });
    expect(back).toMatchObject({ status: 201, body: { id, active: true, displayName: "Countess" } });
    expect(await db.user.findUniqueOrThrow({ where: { id } })).toMatchObject({ deactivatedAt: null, displayName: "Countess" });
  });

  it("gives up a deleted account that an admin reactivates", async () => {
    const admin = await local("root", { role: "admin" });
    const { id } = (await call("POST", "/Users", ada)).body;
    await call("DELETE", `/Users/${id}`);
    holder.user = admin;
    const form = new FormData();
    form.set("userId", id);
    form.set("active", "true");
    expect((await adminSetUserActiveAction(form)).ok).toBe(true);
    expect(await db.scimUser.count()).toBe(0);
    expect((await call("GET", `/Users/${id}`)).body.userName).toBe("ada.lovelace");
  });

  it("does not undo what the person changed in Settings until the IdP changes it", async () => {
    const { id } = (await call("POST", "/Users", ada)).body;
    await db.user.update({ where: { id }, data: { displayName: "Ada ✨", email: "me@home.example" } });
    await call("PUT", `/Users/${id}`, ada);
    expect(await db.user.findUniqueOrThrow({ where: { id } })).toMatchObject({ displayName: "Ada ✨", email: "me@home.example" });
    // The address typed in Settings is not shown to the IdP as its own.
    expect((await call("GET", `/Users/${id}`)).body.emails).toEqual(ada.emails);
    await call("PUT", `/Users/${id}`, { ...ada, displayName: "A. King", emails: [{ value: "king@example.com" }] });
    expect(await db.user.findUniqueOrThrow({ where: { id } })).toMatchObject({ displayName: "A. King", email: "king@example.com" });
  });

  it("adds a number to a taken username and keeps it on a rename", async () => {
    await local("ada");
    const { id } = (await call("POST", "/Users", { userName: "ada@example.com" })).body;
    expect((await db.user.findUniqueOrThrow({ where: { id } })).username).toBe("ada-2");
    const other = (await call("POST", "/Users", { userName: "bob@example.com" })).body;
    expect((await patch(other.id, { op: "replace", path: "userName", value: "ada@example.com" })).status).toBe(409);
    expect((await patch(id, { op: "replace", path: "userName", value: "ada.king@example.com" })).body.userName).toBe("ada.king@example.com");
    expect((await db.user.findUniqueOrThrow({ where: { id } })).username).toBe("ada-2");
  });

  it("pages through everyone", async () => {
    for (const n of ["a1", "a2", "a3"]) await call("POST", "/Users", { userName: n });
    const page = await call("GET", "/Users?startIndex=2&count=1");
    expect(page.body).toMatchObject({ totalResults: 3, startIndex: 2, itemsPerPage: 1 });
    expect(page.body.Resources[0].userName).toBe("a2");
    expect((await call("GET", "/Users?count=0")).body).toMatchObject({ totalResults: 3, Resources: [] });
    expect((await call("GET", '/Users?filter=userName co "a"')).body).toMatchObject({ status: "400", scimType: "invalidFilter" });
  });
});

describe("roles", () => {
  it("makes guests, who lose the boards they own", async () => {
    const guest = (await call("POST", "/Users", { ...ada, userType: "Guest" })).body;
    expect((await db.user.findUniqueOrThrow({ where: { id: guest.id } })).role).toBe("guest");
    const { id } = (await call("POST", "/Users", { userName: "bob" })).body;
    const board = await db.board.create({ data: { name: "B", members: { create: { userId: id, role: "owner" } } } });
    await db.auditLog.deleteMany();
    await patch(id, { op: "Add", path: 'roles[primary eq "True"].value', value: "guest" });
    expect((await db.user.findUniqueOrThrow({ where: { id } })).role).toBe("guest");
    expect((await db.boardMember.findFirstOrThrow({ where: { boardId: board.id } })).role).toBe("member");
    expect(await actions()).toEqual(["user.role", "board.memberRole"]);
    // A sync that does not name the role leaves it.
    expect((await call("PUT", `/Users/${id}`, { userName: "bob" })).body.roles).toEqual([{ value: "guest", primary: true }]);
  });

  it("never deactivates, deletes or demotes the last active admin", async () => {
    const root = await local("root", { role: "admin" });
    const off = [{ op: "replace", path: "active", value: false }];
    expect((await call("PATCH", `/Users/${root.id}`, { Operations: off })).status).toBe(403);
    expect((await patch(root.id, { op: "replace", path: "roles", value: [{ value: "member" }] })).status).toBe(403);
    expect((await call("DELETE", `/Users/${root.id}`)).status).toBe(403);
    // Refused as a whole: the account is not taken over either.
    expect(await db.scimUser.count()).toBe(0);
    await local("second", { role: "admin" });
    expect((await call("PATCH", `/Users/${root.id}`, { Operations: off })).status).toBe(200);
  });
});

describe("accounts that were here before", () => {
  it("are found by username and taken over by the first write", async () => {
    const bob = await local("bob", { email: "typed@home.example" });
    expect((await call("POST", "/Users", { userName: "Bob" })).status).toBe(409);
    const found = (await find("Bob")).body.Resources[0];
    expect(found).toMatchObject({ id: bob.id, emails: [] });
    expect(await db.scimUser.count()).toBe(0);
    await call("PUT", `/Users/${bob.id}`, { userName: "Bob", externalId: "7" });
    expect(await db.scimUser.findFirstOrThrow()).toMatchObject({ userId: bob.id, externalId: "7", email: null });
    // Nothing the IdP did not send is touched.
    expect(await db.user.findUniqueOrThrow({ where: { id: bob.id } })).toMatchObject({ displayName: "bob", email: "typed@home.example" });
    expect(await actions()).toEqual(["scim.link"]);
  });

  it("are found by the email of their single sign-on, never by the one in Settings unless allowed", async () => {
    const sso = await local("sam", { identities: { create: { provider: "oidc", subject: "s1", email: "sam@example.com" } } });
    const typed = await local("mallory", { email: "Boss@example.com" });
    // Shown under the name that was asked for, which clients compare.
    expect((await find("Sam@example.com")).body.Resources).toMatchObject([{ id: sso.id, userName: "Sam@example.com" }]);
    // Still found when the takeover did not name the address.
    await patch(sso.id, { op: "add", path: "externalId", value: "9" });
    expect((await find("sam@example.com")).body.Resources).toMatchObject([{ id: sso.id }]);
    expect((await call("POST", "/Users", { userName: "sam@example.com" })).status).toBe(409);

    expect((await find("boss@example.com")).body.totalResults).toBe(0);
    vi.stubEnv("SCIM_MATCH_EMAIL", "true");
    expect((await find("boss@example.com")).body.Resources).toMatchObject([{ id: typed.id }]);
  });
});

describe("first single sign-on of a provisioned user", () => {
  beforeEach(() => {
    vi.stubEnv("OIDC_ISSUER", "https://idp.test");
    vi.stubEnv("OIDC_CLIENT_ID", "id");
    vi.stubEnv("OIDC_CLIENT_SECRET", "secret");
  });
  const signIn = (profile: Record<string, unknown>) => handleSsoSignIn(profile, async () => null);
  const identity = () => db.userIdentity.findFirst({ select: { userId: true, subject: true } });

  it("links by externalId or by verified email", async () => {
    const { id } = (await call("POST", "/Users", ada)).body;
    expect(await signIn({ sub: "ext-ada" })).toBe(true);
    expect(await identity()).toEqual({ userId: id, subject: "ext-ada" });
    await db.userIdentity.deleteMany();
    expect(await signIn({ sub: "other", email: "Ada.Lovelace@example.com", email_verified: true })).toBe(true);
    expect(await identity()).toEqual({ userId: id, subject: "other" });
    // Someone else's login can not take the account over afterwards.
    expect(await signIn({ sub: "third", email: "ada.lovelace@example.com", email_verified: true })).toBe("/login?error=SsoNotLinked");
  });

  it("needs SCIM_TRUST_EMAIL for an IdP that does not say whether the email is verified", async () => {
    await call("POST", "/Users", ada);
    const entra = { sub: "pairwise", email: "ada.lovelace@example.com" };
    expect(await signIn(entra)).toBe("/login?error=SsoSignupDisabled");
    vi.stubEnv("SCIM_TRUST_EMAIL", "true");
    expect(await signIn({ ...entra, email_verified: false })).toBe("/login?error=SsoSignupDisabled");
    expect(await signIn(entra)).toBe(true);
  });

  it("does not trust an address typed in Settings, and refuses deactivated and deleted users", async () => {
    vi.stubEnv("OIDC_ALLOW_SIGNUP", "true");
    const { id } = (await call("POST", "/Users", ada)).body;
    const mallory = (await call("POST", "/Users", { userName: "mallory" })).body;
    await db.user.update({ where: { id: mallory.id }, data: { email: "boss@example.com" } });
    expect(await signIn({ sub: "boss", email: "boss@example.com", email_verified: true })).toBe(true);
    expect((await identity())?.userId).not.toBe(mallory.id);

    await patch(id, { op: "replace", path: "active", value: false });
    expect(await signIn({ sub: "ext-ada" })).toBe("/login?error=SsoDeactivated");
    await call("DELETE", `/Users/${id}`);
    expect(await signIn({ sub: "ext-ada" })).toBe("/login?error=SsoDeactivated");
  });
});
