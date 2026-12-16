// SCIM 2.0 (RFC 7643, RFC 7644): pure helpers shared by the endpoint
// (src/server/scim-http.ts) and the tests. Configuration, filters, reading
// what an identity provider sends, PATCH, and the documents that describe
// the service. No database access. See docs/SCIM.md.

import type { Role } from "@/lib/labels";

export const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
export const GROUP_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Group";
export const LIST_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
export const PATCH_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
export const ERROR_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:Error";

export const MIN_TOKEN_LENGTH = 32;
export const MAX_PAGE = 200;
export const DEFAULT_PAGE = 100;
const MAX_TEXT = 255;
const MAX_PATCH_OPS = 100;

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface ScimConfig {
  /** The bearer token the identity provider sends. */
  token: string;
  /** Look up existing users by the email address in their Settings. */
  matchEmail: boolean;
  /** Link single sign-on by email even when the IdP does not say it is verified. */
  trustEmail: boolean;
}

const truthy = (v: string | undefined) => /^(1|true|yes|on)$/i.test(v?.trim() ?? "");

/** Null (SCIM is off) unless a long enough token is set. */
export function scimConfig(env: Record<string, string | undefined> = process.env): ScimConfig | null {
  const token = env.SCIM_TOKEN?.trim() ?? "";
  if (token.length < MIN_TOKEN_LENGTH) return null;
  return { token, matchEmail: truthy(env.SCIM_MATCH_EMAIL), trustEmail: truthy(env.SCIM_TRUST_EMAIL) };
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type ScimErrorType =
  | "invalidFilter"
  | "uniqueness"
  | "mutability"
  | "invalidSyntax"
  | "invalidPath"
  | "noTarget"
  | "invalidValue";

export class ScimError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly scimType?: ScimErrorType,
  ) {
    super(message);
    this.name = "ScimError";
  }
}

// ---------------------------------------------------------------------------
// Filters: `attribute eq "value"`, joined with `and`. That is what Okta,
// Microsoft Entra ID and Authentik send to find a user before creating one.
// ---------------------------------------------------------------------------

export const FILTER_ATTRS = ["id", "userName", "externalId", "email", "displayName", "active"] as const;
export type FilterAttr = (typeof FILTER_ATTRS)[number];
export interface FilterTerm<A extends string = FilterAttr> {
  attr: A;
  value: string | boolean;
}
export type GroupFilterAttr = "id" | "displayName" | "externalId" | "member";

const FILTER_NAMES: Record<string, FilterAttr> = {
  id: "id",
  username: "userName",
  externalid: "externalId",
  emails: "email",
  "emails.value": "email",
  'emails[type eq "work"].value': "email",
  displayname: "displayName",
  active: "active",
};

const GROUP_FILTER_NAMES: Record<string, GroupFilterAttr> = {
  id: "id",
  displayname: "displayName",
  externalid: "externalId",
  members: "member",
  "members.value": "member",
};

const TERM_RE =
  /^\s*([A-Za-z][\w:.$-]*(?:\[[^\]]*\](?:\.\w+)?)?)\s+([A-Za-z]{2})\s+("(?:[^"\\]|\\.)*"|true|false)\s*(?:(and)\s+(?=\S)|$)/i;

function withoutSchema(name: string): string {
  const schema = [USER_SCHEMA, GROUP_SCHEMA].find((s) => name.toLowerCase().startsWith(`${s.toLowerCase()}:`));
  return schema ? name.slice(schema.length + 1) : name;
}

export const parseFilter = (filter: string | null) =>
  filterTerms(filter, FILTER_NAMES, "userName, externalId, id, emails.value, displayName, active");
export const parseGroupFilter = (filter: string | null) =>
  filterTerms(filter, GROUP_FILTER_NAMES, "displayName, externalId, id, members.value");

function filterTerms<A extends string>(filter: string | null, names: Record<string, A>, supported: string): FilterTerm<A>[] {
  if (!filter?.trim()) return [];
  const terms: FilterTerm<A>[] = [];
  let rest = filter;
  let more = true;
  while (more) {
    const m = TERM_RE.exec(rest);
    const attr = m && names[withoutSchema(m[1]).toLowerCase()];
    if (!m || !attr || m[2].toLowerCase() !== "eq" || terms.length >= 10) {
      throw new ScimError(
        400,
        `Only filters of the form attribute eq "value", joined with "and", are supported, for: ${supported}.`,
        "invalidFilter",
      );
    }
    let value: string | boolean;
    if (m[3].startsWith('"')) {
      try {
        value = JSON.parse(m[3]) as string;
      } catch {
        throw new ScimError(400, "The filter has a value that is not a valid string.", "invalidFilter");
      }
    } else {
      value = m[3].toLowerCase() === "true";
    }
    if (attr === "active") value = booleanOf(value, "active");
    else if (typeof value !== "string") {
      throw new ScimError(400, `The filter value of ${attr} must be a string.`, "invalidFilter");
    }
    terms.push({ attr, value });
    rest = rest.slice(m[0].length);
    more = !!m[4];
  }
  return terms;
}

/** `startIndex` (from 1) and `count`, corrected instead of refused as the RFC asks. */
export function pageOf(params: URLSearchParams): { startIndex: number; count: number } {
  const int = (name: string, fallback: number) => {
    const raw = params.get(name);
    const n = raw === null || raw.trim() === "" ? fallback : Number(raw);
    if (!Number.isInteger(n)) throw new ScimError(400, `${name} must be an integer.`, "invalidValue");
    return n;
  };
  return {
    startIndex: Math.min(Math.max(1, int("startIndex", 1)), 1_000_000_000),
    count: Math.min(Math.max(0, int("count", DEFAULT_PAGE)), MAX_PAGE),
  };
}

// ---------------------------------------------------------------------------
// Users as the identity provider sends them
// ---------------------------------------------------------------------------

export interface ScimAttrs {
  userName: string;
  externalId: string | null;
  displayName: string | null;
  givenName: string | null;
  familyName: string | null;
  /** Lower case. */
  email: string | null;
  /** Undefined when not sent: keep what it is. */
  active?: boolean;
  /** Undefined when not sent, or not a role Kanbun has: keep what it is. */
  role?: Role;
}

type Doc = Record<string, unknown>;
const isObject = (v: unknown): v is Doc => !!v && typeof v === "object" && !Array.isArray(v);

/** Attribute names ignore case (RFC 7643, 2.1). */
function get(doc: Doc, name: string): unknown {
  if (name in doc) return doc[name];
  const key = Object.keys(doc).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : doc[key];
}

function text(value: unknown, name: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new ScimError(400, `${name} must be a string.`, "invalidValue");
  const trimmed = value.trim();
  if (trimmed.length > MAX_TEXT) throw new ScimError(400, `${name} is longer than ${MAX_TEXT} characters.`, "invalidValue");
  return trimmed || null;
}

/** Microsoft Entra ID sends booleans as the strings "True" and "False". */
function booleanOf(value: unknown, name: string): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string" && /^(true|false)$/i.test(value.trim())) return value.trim().toLowerCase() === "true";
  throw new ScimError(400, `${name} must be true or false.`, "invalidValue");
}

/** The entries of a multi-valued attribute; a bare string is taken as its value. */
function entries(value: unknown): Doc[] {
  const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  return list.flatMap((v) => (isObject(v) ? [v] : typeof v === "string" ? [{ value: v }] : []));
}

const isPrimary = (e: Doc) => String(get(e, "primary")).toLowerCase() === "true";
const typeOf = (e: Doc) => String(get(e, "type") ?? "").toLowerCase();

function mainEmail(value: unknown): string | null {
  const list = entries(value).filter((e) => text(get(e, "value"), "emails.value"));
  const pick = list.find(isPrimary) ?? list.find((e) => typeOf(e) === "work") ?? list[0];
  return pick ? text(get(pick, "value"), "emails.value")!.toLowerCase() : null;
}

const ROLE_ORDER = ["admin", "member", "guest"] as const satisfies readonly Role[];

function roleIn(values: string[]): Role | undefined {
  const given = values.map((v) => v.trim().toLowerCase());
  return ROLE_ORDER.find((r) => given.includes(r));
}

/** Entra ID sends an app role as a JSON string: {"id":…,"value":"guest","displayName":…}. */
function roleValue(entry: Doc): string {
  const raw = get(entry, "value");
  if (typeof raw !== "string") return "";
  if (!raw.trimStart().startsWith("{")) return raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isObject(parsed) ? String(get(parsed, "value") ?? "") : "";
  } catch {
    return "";
  }
}

/**
 * The instance role: the highest known one in `roles`, else `userType` when
 * it is Guest or Member (never admin: the name is too easy to map by accident).
 */
function roleOf(doc: Doc): Role | undefined {
  const role = roleIn(entries(get(doc, "roles")).map(roleValue));
  if (role) return role;
  const userType = get(doc, "userType");
  const fromType = typeof userType === "string" ? roleIn([userType]) : undefined;
  return fromType === "admin" ? undefined : fromType;
}

/** Reads a User resource (POST, PUT). Attributes Kanbun has no use for are ignored. */
export function parseUser(body: unknown): ScimAttrs {
  if (!isObject(body)) throw new ScimError(400, "The body must be a User resource.", "invalidSyntax");
  const userName = text(get(body, "userName"), "userName");
  if (!userName) throw new ScimError(400, "userName is required.", "invalidValue");
  const name = get(body, "name");
  const part = (key: string) => (isObject(name) ? text(get(name, key), `name.${key}`) : null);
  const given = part("givenName");
  const family = part("familyName");
  const active = get(body, "active");
  return {
    userName,
    externalId: text(get(body, "externalId"), "externalId"),
    displayName: text(get(body, "displayName"), "displayName") ?? part("formatted"),
    givenName: given,
    familyName: family,
    email: mainEmail(get(body, "emails")),
    ...(active === undefined || active === null ? {} : { active: booleanOf(active, "active") }),
    ...((role) => (role ? { role } : {}))(roleOf(body)),
  };
}

/** The name people see in Kanbun, at most 64 characters. */
export function shownName(a: Pick<ScimAttrs, "displayName" | "givenName" | "familyName" | "userName">): string {
  const full = [a.givenName, a.familyName].filter(Boolean).join(" ");
  return Array.from(a.displayName || full || a.userName).slice(0, 64).join("").trim();
}

// ---------------------------------------------------------------------------
// PATCH (RFC 7644, 3.5.2), with the liberties Entra ID and Okta take:
// capitalized operations, dotted names as keys, strings for booleans.
// ---------------------------------------------------------------------------

const SIMPLE = ["userName", "externalId", "displayName", "active", "userType"] as const;
const MULTI = ["emails", "roles"] as const;
const PATH_RE = /^([A-Za-z$][\w$-]*)(?:\[\s*([^\]]*?)\s*\])?(?:\.([A-Za-z$][\w$-]*))?$/;
const ENTRY_FILTER_RE = /^(\w+)\s+eq\s+(?:"([^"]*)"|(true|false))$/i;

type Op = "add" | "replace" | "remove";
const same = <T extends string>(list: readonly T[], name: string) => list.find((n) => n.toLowerCase() === name.toLowerCase());

function patchEntries(doc: Doc, attr: (typeof MULTI)[number], op: Op, filter: string | undefined, sub: string | undefined, value: unknown) {
  const current = entries(doc[attr]);
  if (!filter) {
    if (sub && sub.toLowerCase() !== "value") return;
    // Kanbun keeps one email address and one role, so adding replaces too.
    doc[attr] = op === "remove" ? [] : value;
    return;
  }
  const m = ENTRY_FILTER_RE.exec(filter);
  if (!m) throw new ScimError(400, `The path filter "${filter.slice(0, 80)}" is not supported.`, "invalidPath");
  const key = m[1].toLowerCase();
  const wanted = (m[2] ?? m[3]).toLowerCase();
  const matches = (e: Doc) => String(get(e, key) ?? "").toLowerCase() === wanted;
  if (op === "remove") {
    doc[attr] = current.filter((e) => !matches(e));
    return;
  }
  if (sub && sub.toLowerCase() !== "value") return; // emails[…].type and the like
  const next = sub ? value : isObject(value) ? get(value, "value") : value;
  const target = current.find(matches);
  if (target) target.value = next;
  else current.push({ [key]: m[2] ?? true, value: next });
  doc[attr] = current;
}

function patchPath(doc: Doc, op: Op, path: string, value: unknown) {
  const bare = withoutSchema(path.trim());
  // Extension attributes (the enterprise user's department, manager, ...).
  if (/^urn:/i.test(bare)) return;
  const m = PATH_RE.exec(bare);
  if (!m) throw new ScimError(400, `The path "${path.slice(0, 80)}" is not valid.`, "invalidPath");
  const [, attr, filter, sub] = m;
  const simple = same(SIMPLE, attr);
  if (simple) {
    if (op === "remove") delete doc[simple];
    else doc[simple] = value;
    return;
  }
  const multi = same(MULTI, attr);
  if (multi) return patchEntries(doc, multi, op, filter, sub, value);
  if (attr.toLowerCase() === "name") {
    const name = { ...(isObject(doc.name) ? doc.name : {}) };
    if (sub) {
      const key = same(["givenName", "familyName", "formatted"], sub);
      if (!key) return;
      if (op === "remove") delete name[key];
      else name[key] = value;
      doc.name = name;
    } else if (op === "remove") {
      doc.name = {};
    } else if (isObject(value)) {
      for (const key of ["givenName", "familyName", "formatted"]) {
        const v = get(value, key);
        if (v !== undefined) name[key] = v;
      }
      doc.name = name;
    }
    return;
  }
  if (attr.toLowerCase() === "id") throw new ScimError(400, "id can not be changed.", "mutability");
  // Anything else is an attribute Kanbun does not keep.
}

/**
 * Calls `apply` for every attribute the PatchOp names. An operation without a
 * path has an object of attributes as its value.
 */
function eachOperation(body: unknown, maxOps: number, apply: (op: Op, path: string, value: unknown) => void) {
  const ops = isObject(body) ? get(body, "Operations") : undefined;
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new ScimError(400, "The body must be a PatchOp with Operations.", "invalidSyntax");
  }
  if (ops.length > maxOps) throw new ScimError(400, `At most ${maxOps} operations per request.`, "invalidValue");
  for (const raw of ops) {
    const op = isObject(raw) ? String(get(raw, "op") ?? "").toLowerCase() : "";
    if (!isObject(raw) || (op !== "add" && op !== "replace" && op !== "remove")) {
      throw new ScimError(400, "Every operation needs an op: add, replace or remove.", "invalidSyntax");
    }
    const path = get(raw, "path");
    const value = get(raw, "value");
    if (typeof path === "string" && path.trim()) {
      apply(op, path, value);
    } else if (op === "remove") {
      throw new ScimError(400, "A remove operation needs a path.", "noTarget");
    } else if (isObject(value)) {
      for (const [key, v] of Object.entries(value)) if (key !== "schemas" && key !== "id") apply(op, key, v);
    } else {
      throw new ScimError(400, "An operation without a path needs an object as its value.", "invalidValue");
    }
  }
}

/** `current` is the user as stored, without active and role: those only change when an operation names them. */
export function applyPatch(current: Omit<ScimAttrs, "active" | "role">, body: unknown): ScimAttrs {
  const doc: Doc = {
    userName: current.userName,
    externalId: current.externalId,
    displayName: current.displayName,
    name: { givenName: current.givenName, familyName: current.familyName },
    emails: current.email ? [{ value: current.email, type: "work", primary: true }] : [],
  };
  eachOperation(body, MAX_PATCH_OPS, (op, path, value) => patchPath(doc, op, path, value));
  return parseUser(doc);
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

/** Changes to a member list, in order. Ids are those of Kanbun users. */
export interface MemberOp {
  op: "add" | "remove" | "set";
  ids: string[];
}

/** What a request says about a group. What it does not mention is undefined. */
export interface GroupChange {
  displayName?: string;
  externalId?: string | null;
  members: MemberOp[];
}

/** A whole Group resource. */
export interface NewGroup extends GroupChange {
  displayName: string;
  externalId: string | null;
}

function memberIds(value: unknown): string[] {
  return entries(value).flatMap((e) => text(get(e, "value"), "members.value") ?? []);
}

function groupName(value: unknown): string {
  const name = text(value, "displayName");
  if (!name) throw new ScimError(400, "displayName is required.", "invalidValue");
  return name;
}

/**
 * Reads a Group resource (POST, PUT). A body without `members` leaves the
 * members as they are: taking everyone off their boards needs an explicit [].
 */
export function parseGroup(body: unknown): NewGroup {
  if (!isObject(body)) throw new ScimError(400, "The body must be a Group resource.", "invalidSyntax");
  const members = get(body, "members");
  return {
    displayName: groupName(get(body, "displayName")),
    externalId: text(get(body, "externalId"), "externalId"),
    members: members === undefined || members === null ? [] : [{ op: "set", ids: memberIds(members) }],
  };
}

/** Reads a PatchOp for a group. Authentik sends one operation per member, so only the body size limits them. */
export function parseGroupPatch(body: unknown): GroupChange {
  const change: GroupChange = { members: [] };
  eachOperation(body, Infinity, (op, path, value) => {
    const m = PATH_RE.exec(withoutSchema(path.trim()));
    if (!m) {
      if (/^urn:/i.test(path.trim())) return;
      throw new ScimError(400, `The path "${path.slice(0, 80)}" is not valid.`, "invalidPath");
    }
    const [, attr, filter, sub] = m;
    switch (attr.toLowerCase()) {
      case "displayname":
        change.displayName = groupName(op === "remove" ? null : value);
        return;
      case "externalid":
        change.externalId = op === "remove" ? null : text(value, "externalId");
        return;
      case "id":
        throw new ScimError(400, "id can not be changed.", "mutability");
      case "members": {
        if (filter) {
          const f = ENTRY_FILTER_RE.exec(filter);
          if (!f || f[1].toLowerCase() !== "value" || f[2] === undefined) {
            throw new ScimError(400, `The path filter "${filter.slice(0, 80)}" is not supported.`, "invalidPath");
          }
          if (op === "remove" && !sub) change.members.push({ op: "remove", ids: [f[2]] });
          return; // members[…].display and the like
        }
        if (sub) return;
        if (op !== "remove") change.members.push({ op: op === "add" ? "add" : "set", ids: memberIds(value) });
        // Entra ID names whom to remove in the value; without one it means everyone.
        else if (value === undefined || value === null) change.members.push({ op: "set", ids: [] });
        else change.members.push({ op: "remove", ids: memberIds(value) });
      }
      // Anything else is an attribute Kanbun does not keep.
    }
  });
  return change;
}

/** The member list after the changes. */
export function applyMemberOps(current: Iterable<string>, ops: MemberOp[]): Set<string> {
  let members = new Set(current);
  for (const { op, ids } of ops) {
    if (op === "set") members = new Set(ids);
    else for (const id of ids) if (op === "add") members.add(id); else members.delete(id);
  }
  return members;
}

/** Whether the client wants the member list: `excludedAttributes=members` and `attributes=` leave it out. */
export function wantsMembers(params: URLSearchParams): boolean {
  const names = (key: string) =>
    (params.get(key) ?? "").split(",").map((n) => withoutSchema(n.trim()).toLowerCase().split(".")[0]).filter(Boolean);
  const only = names("attributes");
  return only.length ? only.includes("members") : !names("excludedAttributes").includes("members");
}

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

export interface ScimUserRow {
  id: string;
  userName: string;
  externalId: string | null;
  displayName: string | null;
  givenName: string | null;
  familyName: string | null;
  email: string | null;
  active: boolean;
  role: Role;
  createdAt: Date;
  updatedAt: Date;
}

export function userResource(u: ScimUserRow, base: string) {
  const name = {
    ...(u.givenName ? { givenName: u.givenName } : {}),
    ...(u.familyName ? { familyName: u.familyName } : {}),
  };
  return {
    schemas: [USER_SCHEMA],
    id: u.id,
    ...(u.externalId ? { externalId: u.externalId } : {}),
    userName: u.userName,
    ...(u.displayName ? { displayName: u.displayName } : {}),
    ...(Object.keys(name).length ? { name } : {}),
    active: u.active,
    emails: u.email ? [{ value: u.email, type: "work", primary: true }] : [],
    roles: [{ value: u.role, primary: true }],
    userType: u.role === "guest" ? "Guest" : "Member",
    meta: {
      resourceType: "User",
      created: u.createdAt.toISOString(),
      lastModified: u.updatedAt.toISOString(),
      location: `${base}/Users/${u.id}`,
    },
  };
}

export interface ScimGroupRow {
  id: string;
  displayName: string;
  externalId: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** Left out when the client did not ask for them. */
  members?: { id: string; name: string }[];
}

export function groupResource(g: ScimGroupRow, base: string) {
  return {
    schemas: [GROUP_SCHEMA],
    id: g.id,
    ...(g.externalId ? { externalId: g.externalId } : {}),
    displayName: g.displayName,
    ...(g.members
      ? { members: g.members.map((m) => ({ value: m.id, display: m.name, type: "User", $ref: `${base}/Users/${m.id}` })) }
      : {}),
    meta: {
      resourceType: "Group",
      created: g.createdAt.toISOString(),
      lastModified: g.updatedAt.toISOString(),
      location: `${base}/Groups/${g.id}`,
    },
  };
}

export function listResponse(resources: unknown[], totalResults: number, startIndex: number) {
  return { schemas: [LIST_SCHEMA], totalResults, startIndex, itemsPerPage: resources.length, Resources: resources };
}

export function serviceProviderConfig(base: string) {
  return {
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: MAX_PAGE },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [
      {
        type: "oauthbearertoken",
        name: "Bearer token",
        description: "The instance's SCIM_TOKEN in the Authorization header.",
        primary: true,
      },
    ],
    meta: { resourceType: "ServiceProviderConfig", location: `${base}/ServiceProviderConfig` },
  };
}

export function resourceTypes(base: string) {
  return [
    {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"],
      id: "User",
      name: "User",
      description: "Kanbun accounts",
      endpoint: "/Users",
      schema: USER_SCHEMA,
      meta: { resourceType: "ResourceType", location: `${base}/ResourceTypes/User` },
    },
    {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"],
      id: "Group",
      name: "Group",
      description: "Groups that an admin can link to boards",
      endpoint: "/Groups",
      schema: GROUP_SCHEMA,
      meta: { resourceType: "ResourceType", location: `${base}/ResourceTypes/Group` },
    },
  ];
}

export function schemas(base: string) {
  const attr = (name: string, description: string, more: Record<string, unknown> = {}) => ({
    name,
    type: "string",
    multiValued: false,
    description,
    required: false,
    caseExact: false,
    mutability: "readWrite",
    returned: "default",
    uniqueness: "none",
    ...more,
  });
  return [
    {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:Schema"],
      id: USER_SCHEMA,
      name: "User",
      description: "Kanbun accounts",
      attributes: [
        attr("userName", "The name the identity provider knows the user by.", { required: true, uniqueness: "server" }),
        attr("externalId", "The identity provider's own id of the user.", { caseExact: true }),
        attr("displayName", "The name people see in Kanbun."),
        attr("name", "Used for the shown name when there is no displayName.", {
          type: "complex",
          subAttributes: [attr("givenName", "First name."), attr("familyName", "Last name.")],
        }),
        attr("active", "False deactivates the account.", { type: "boolean" }),
        attr("emails", "One address is kept: the primary one, else the work one, else the first.", {
          type: "complex",
          multiValued: true,
          subAttributes: [
            attr("value", "Email address."),
            attr("type", "Always work."),
            attr("primary", "Always true.", { type: "boolean" }),
          ],
        }),
        attr("roles", "The instance role: admin, member or guest.", {
          type: "complex",
          multiValued: true,
          subAttributes: [
            attr("value", "Role name.", { canonicalValues: ["admin", "member", "guest"] }),
            attr("primary", "Always true.", { type: "boolean" }),
          ],
        }),
        attr("userType", "Guest or Member, used when roles is not sent.", { canonicalValues: ["Guest", "Member"] }),
      ],
      meta: { resourceType: "Schema", location: `${base}/Schemas/${USER_SCHEMA}` },
    },
    {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:Schema"],
      id: GROUP_SCHEMA,
      name: "Group",
      description: "Groups that an admin can link to boards",
      attributes: [
        attr("displayName", "The group's name.", { required: true, uniqueness: "server" }),
        attr("externalId", "The identity provider's own id of the group.", { caseExact: true }),
        attr("members", "Users in the group. Nested groups are ignored.", {
          type: "complex",
          multiValued: true,
          subAttributes: [
            attr("value", "The user's id.", { caseExact: true, mutability: "immutable" }),
            attr("display", "The user's name.", { mutability: "readOnly" }),
            attr("type", "Always User.", { mutability: "immutable", canonicalValues: ["User"] }),
          ],
        }),
      ],
      meta: { resourceType: "Schema", location: `${base}/Schemas/${GROUP_SCHEMA}` },
    },
  ];
}
