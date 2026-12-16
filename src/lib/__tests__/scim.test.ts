import { describe, expect, it } from "vitest";
import {
  ScimError,
  applyMemberOps,
  applyPatch,
  pageOf,
  parseFilter,
  parseGroup,
  parseGroupPatch,
  parseUser,
  scimConfig,
  shownName,
  wantsMembers,
} from "@/lib/scim";

const errorOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    if (err instanceof ScimError) return { status: err.status, type: err.scimType };
    throw err;
  }
  return null;
};

describe("scimConfig", () => {
  it("is off without a token of at least 32 characters", () => {
    expect(scimConfig({})).toBeNull();
    expect(scimConfig({ SCIM_TOKEN: "x".repeat(31) })).toBeNull();
    expect(scimConfig({ SCIM_TOKEN: ` ${"x".repeat(32)} `, SCIM_TRUST_EMAIL: "true" })).toEqual({
      token: "x".repeat(32),
      matchEmail: false,
      trustEmail: true,
    });
  });
});

describe("parseFilter", () => {
  it("reads what Okta, Entra ID and Authentik send", () => {
    expect(parseFilter(null)).toEqual([]);
    expect(parseFilter('userName eq "Ada@Example.com"')).toEqual([{ attr: "userName", value: "Ada@Example.com" }]);
    expect(parseFilter('externalId Eq "a and b"')).toEqual([{ attr: "externalId", value: "a and b" }]);
    expect(parseFilter('emails[type eq "work"].value eq "a@b.c"')).toEqual([{ attr: "email", value: "a@b.c" }]);
    expect(parseFilter('urn:ietf:params:scim:schemas:core:2.0:User:userName eq "a\\"b" and active eq "True"')).toEqual([
      { attr: "userName", value: 'a"b' },
      { attr: "active", value: true },
    ]);
    expect(parseFilter("active eq false")).toEqual([{ attr: "active", value: false }]);
  });

  it("refuses everything else instead of answering with the wrong users", () => {
    for (const f of [
      'userName co "a"',
      'userName eq "a" or userName eq "b"',
      'nickName eq "a"',
      "userName eq a",
      'userName eq "a" and',
      'userName eq "a" userName eq "b"',
      "userName pr",
      "userName eq true",
      'userName eq "\\x"',
    ]) {
      expect(errorOf(() => parseFilter(f)), f).toEqual({ status: 400, type: "invalidFilter" });
    }
  });
});

describe("pageOf", () => {
  it("corrects values out of range", () => {
    expect(pageOf(new URLSearchParams())).toEqual({ startIndex: 1, count: 100 });
    expect(pageOf(new URLSearchParams("startIndex=0&count=-1"))).toEqual({ startIndex: 1, count: 0 });
    expect(pageOf(new URLSearchParams("startIndex=5&count=5000"))).toEqual({ startIndex: 5, count: 200 });
    expect(errorOf(() => pageOf(new URLSearchParams("count=x")))).toEqual({ status: 400, type: "invalidValue" });
  });
});

describe("parseUser", () => {
  it("reads a user, ignoring the case of attribute names and what it does not know", () => {
    expect(
      parseUser({
        schemas: [],
        UserName: " Ada@Example.com ",
        externalId: "00u1",
        name: { givenName: "Ada", familyName: "Lovelace", formatted: "Ada Lovelace" },
        emails: [{ value: "home@example.com", type: "home" }, { value: "Ada@Example.com", type: "work" }],
        active: "True",
        password: "secret",
        title: "Countess",
      }),
    ).toEqual({
      userName: "Ada@Example.com",
      externalId: "00u1",
      displayName: "Ada Lovelace",
      givenName: "Ada",
      familyName: "Lovelace",
      email: "ada@example.com",
      active: true,
    });
  });

  it("prefers the primary email address", () => {
    const emails = [{ value: "w@x.y", type: "work" }, { value: "o@x.y", type: "other", primary: "True" }];
    expect(parseUser({ userName: "a", emails }).email).toBe("o@x.y");
  });

  it("takes the role from roles, then from userType, and admin only from roles", () => {
    const role = (more: object) => parseUser({ userName: "a", ...more }).role;
    expect(role({})).toBeUndefined();
    expect(role({ userType: "Guest" })).toBe("guest");
    expect(role({ userType: "Admin" })).toBeUndefined();
    expect(role({ userType: "Contractor" })).toBeUndefined();
    expect(role({ roles: [{ value: "Admin" }], userType: "Guest" })).toBe("admin");
    expect(role({ roles: ["guest", "member"] })).toBe("member");
    expect(role({ roles: [{ value: '{"id":"1","value":"guest","displayName":"Guests"}' }] })).toBe("guest");
    expect(role({ roles: [{ value: "billing" }] })).toBeUndefined();
  });

  it("refuses a body it can not use", () => {
    expect(errorOf(() => parseUser([]))).toEqual({ status: 400, type: "invalidSyntax" });
    expect(errorOf(() => parseUser({ userName: " " }))).toEqual({ status: 400, type: "invalidValue" });
    expect(errorOf(() => parseUser({ userName: "a", active: "maybe" }))).toEqual({ status: 400, type: "invalidValue" });
    expect(errorOf(() => parseUser({ userName: "a".repeat(256) }))).toEqual({ status: 400, type: "invalidValue" });
    expect(errorOf(() => parseUser({ userName: "a", displayName: 4 }))).toEqual({ status: 400, type: "invalidValue" });
  });
});

describe("applyPatch", () => {
  const ada = { userName: "ada", externalId: "1", displayName: "Ada", givenName: "Ada", familyName: "L", email: "ada@x.y" };
  const patch = (...Operations: unknown[]) => applyPatch(ada, { Operations });

  it("leaves what no operation names, active and role included", () => {
    expect(patch({ op: "Replace", path: "displayName", value: "Countess" })).toEqual({ ...ada, displayName: "Countess" });
  });

  it("deactivates the way Entra ID and Okta ask for it", () => {
    expect(patch({ op: "Replace", path: "active", value: "False" }).active).toBe(false);
    expect(patch({ op: "replace", value: { active: false } }).active).toBe(false);
  });

  it("changes names and email addresses by path", () => {
    expect(
      patch(
        { op: "Add", path: "name.familyName", value: "Lovelace" },
        { op: "Replace", path: 'emails[type eq "work"].value', value: "New@x.y" },
        { op: "Replace", path: "urn:ietf:params:scim:schemas:core:2.0:User:externalId", value: "2" },
        { op: "Add", path: "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department", value: "Maths" },
        { op: "Add", path: "title", value: "Countess" },
      ),
    ).toEqual({ ...ada, familyName: "Lovelace", email: "new@x.y", externalId: "2" });
    expect(patch({ op: "replace", value: { "name.givenName": "A.", emails: [{ value: "z@x.y" }] } })).toMatchObject({
      givenName: "A.",
      email: "z@x.y",
    });
    expect(applyPatch({ ...ada, email: null }, { Operations: [{ op: "add", path: 'emails[type eq "work"].value', value: "n@x.y" }] }).email).toBe("n@x.y");
    expect(patch({ op: "remove", path: "emails" }).email).toBeNull();
    expect(patch({ op: "remove", path: "name.givenName" }).givenName).toBeNull();
  });

  it("sets the role from roles or userType", () => {
    expect(patch({ op: "Add", path: 'roles[primary eq "True"].value', value: "guest" }).role).toBe("guest");
    expect(patch({ op: "add", path: "roles", value: [{ value: "admin" }] }).role).toBe("admin");
    expect(patch({ op: "replace", path: "userType", value: "Guest" }).role).toBe("guest");
    expect(patch({ op: "remove", path: "roles" }).role).toBeUndefined();
  });

  it("refuses broken operations", () => {
    expect(errorOf(() => patch())).toEqual({ status: 400, type: "invalidSyntax" });
    expect(errorOf(() => patch({ op: "move", path: "a" }))).toEqual({ status: 400, type: "invalidSyntax" });
    expect(errorOf(() => patch({ op: "remove" }))).toEqual({ status: 400, type: "noTarget" });
    expect(errorOf(() => patch({ op: "replace", path: "emails[", value: "x" }))).toEqual({ status: 400, type: "invalidPath" });
    expect(errorOf(() => patch({ op: "replace", path: "id", value: "x" }))).toEqual({ status: 400, type: "mutability" });
    expect(errorOf(() => patch({ op: "remove", path: "userName" }))).toEqual({ status: 400, type: "invalidValue" });
  });
});

describe("shownName", () => {
  it("falls back from displayName to the full name to userName, at most 64 characters", () => {
    const none = { displayName: null, givenName: null, familyName: null, userName: "ada@x.y" };
    expect(shownName({ ...none, displayName: "Countess", givenName: "Ada" })).toBe("Countess");
    expect(shownName({ ...none, givenName: "Ada", familyName: "Lovelace" })).toBe("Ada Lovelace");
    expect(shownName(none)).toBe("ada@x.y");
    expect(shownName({ ...none, displayName: "x".repeat(80) })).toHaveLength(64);
  });
});

describe("groups", () => {
  const ops = (...Operations: unknown[]) => parseGroupPatch({ Operations });

  it("reads a group, telling no members apart from members not sent", () => {
    expect(parseGroup({ displayName: " Ops " })).toEqual({ displayName: "Ops", externalId: null, members: [] });
    expect(parseGroup({ displayName: "Ops", members: [] }).members).toEqual([{ op: "set", ids: [] }]);
    expect(errorOf(() => parseGroup({ displayName: " " }))).toEqual({ status: 400, type: "invalidValue" });
    expect(errorOf(() => parseGroup([]))).toEqual({ status: 400, type: "invalidSyntax" });
  });

  it("applies member operations in order", () => {
    const { members } = ops(
      { op: "add", path: "members", value: [{ value: "c" }, { value: "d" }] },
      { op: "remove", path: 'members[value eq "a"]' },
      { op: "remove", path: "urn:ietf:params:scim:schemas:core:2.0:Group:members", value: [{ value: "c" }] },
    );
    expect([...applyMemberOps(["a", "b"], members)]).toEqual(["b", "d"]);
    expect(ops({ op: "replace", value: { displayName: "X", externalId: "e", other: 1 } })).toEqual({ displayName: "X", externalId: "e", members: [] });
  });

  it("refuses what it can not read instead of removing the wrong people", () => {
    expect(errorOf(() => ops({ op: "remove", path: 'members[display eq "Ann"]' }))).toEqual({ status: 400, type: "invalidPath" });
    expect(errorOf(() => ops({ op: "remove", path: "displayName" }))).toEqual({ status: 400, type: "invalidValue" });
    expect(errorOf(() => ops({ op: "replace", path: "id", value: "x" }))).toEqual({ status: 400, type: "mutability" });
  });

  it("knows when members are not wanted", () => {
    const wants = (q: string) => wantsMembers(new URLSearchParams(q));
    expect(wants("")).toBe(true);
    expect(wants("excludedAttributes=members")).toBe(false);
    expect(wants("attributes=id,displayName")).toBe(false);
    expect(wants("attributes=members.value")).toBe(true);
  });
});
