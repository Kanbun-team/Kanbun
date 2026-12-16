// /api/scim/v2/*: where an identity provider manages users and
// groups (docs/SCIM.md). There is no session: the IdP sends the instance's
// SCIM_TOKEN as a bearer token. Off, and answering 404, until that is set.

import {
  ERROR_SCHEMA,
  MIN_TOKEN_LENGTH,
  ScimError,
  groupResource,
  listResponse,
  pageOf,
  parseFilter,
  parseGroup,
  parseGroupFilter,
  parseGroupPatch,
  parseUser,
  resourceTypes,
  schemas,
  scimConfig,
  serviceProviderConfig,
  userResource,
  wantsMembers,
  type ScimConfig,
} from "@/lib/scim";
import { secretMatches } from "@/lib/inbound-email";
import { getLimiter } from "@/lib/limiter";
import { clientIp } from "@/lib/rate-limit";
import { appBaseUrl } from "@/server/email";
import {
  createScimUser,
  deleteScimUser,
  getScimUser,
  listScimUsers,
  patchScimUser,
  replaceScimUser,
} from "@/server/scim";
import { changeScimGroup, createScimGroup, deleteScimGroup, getScimGroup, listScimGroups } from "@/server/scim-groups";
import { readTextLimited } from "@/server/transfer/http";

const MAX_BODY_BYTES = 256_000;
/** A group can be sent with all its members: room for about 20,000. */
const MAX_GROUP_BODY_BYTES = 4_000_000;
/** Wrong tokens per client address per minute before answering 429. */
const AUTH_FAILURES_PER_MINUTE = 30;
const AUTH_WINDOW_MS = 60_000;

function reply(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: {
      ...(body === null ? {} : { "Content-Type": "application/scim+json; charset=utf-8" }),
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

/** RFC 7644, 3.12. The status is a string there. */
function failure(status: number, detail: string, scimType?: string, headers?: Record<string, string>): Response {
  return reply(status, { schemas: [ERROR_SCHEMA], status: String(status), ...(scimType ? { scimType } : {}), detail }, headers);
}

async function refused(req: Request, config: ScimConfig): Promise<Response | null> {
  const given = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (given && secretMatches(given, config.token)) return null;
  const limit = await getLimiter().hit(`scim-auth-fail:${clientIp(req.headers)}`, AUTH_FAILURES_PER_MINUTE, AUTH_WINDOW_MS);
  if (!limit.allowed) {
    const retry = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000));
    return failure(429, "Too many failed attempts. Try again later.", undefined, { "Retry-After": String(retry) });
  }
  return failure(401, "Missing or wrong bearer token.", undefined, { "WWW-Authenticate": 'Bearer realm="kanbun-scim"' });
}

async function readBody(req: Request, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/scim+json" && type !== "application/json") {
    throw new ScimError(415, "Send the body as application/scim+json.");
  }
  const text = await readTextLimited(req, maxBytes);
  if (text === null) throw new ScimError(413, "The body is too large.");
  try {
    return JSON.parse(text);
  } catch {
    throw new ScimError(400, "The body is not valid JSON.", "invalidSyntax");
  }
}

const notAllowed = (allow: string) => failure(405, "Method not allowed.", undefined, { Allow: allow });

async function users(req: Request, id: string | undefined, base: string, config: ScimConfig): Promise<Response> {
  if (id === undefined) {
    if (req.method === "GET") {
      const params = new URL(req.url).searchParams;
      const page = pageOf(params);
      const { total, rows } = await listScimUsers(parseFilter(params.get("filter")), page, config);
      return reply(200, listResponse(rows.map((u) => userResource(u, base)), total, page.startIndex));
    }
    if (req.method === "POST") {
      const user = userResource(await createScimUser(parseUser(await readBody(req)), config), base);
      return reply(201, user, { Location: user.meta.location });
    }
    return notAllowed("GET, POST");
  }
  switch (req.method) {
    case "GET":
      return reply(200, userResource(await getScimUser(id), base));
    case "PUT":
      return reply(200, userResource(await replaceScimUser(id, parseUser(await readBody(req))), base));
    case "PATCH":
      return reply(200, userResource(await patchScimUser(id, await readBody(req)), base));
    case "DELETE":
      await deleteScimUser(id);
      return reply(204, null);
    default:
      return notAllowed("GET, PUT, PATCH, DELETE");
  }
}

async function groups(req: Request, id: string | undefined, base: string): Promise<Response> {
  const params = new URL(req.url).searchParams;
  const body = () => readBody(req, MAX_GROUP_BODY_BYTES);
  if (id === undefined) {
    if (req.method === "GET") {
      const page = pageOf(params);
      const { total, rows } = await listScimGroups(parseGroupFilter(params.get("filter")), page, wantsMembers(params));
      return reply(200, listResponse(rows.map((g) => groupResource(g, base)), total, page.startIndex));
    }
    if (req.method === "POST") {
      const group = groupResource(await createScimGroup(parseGroup(await body())), base);
      return reply(201, group, { Location: group.meta.location });
    }
    return notAllowed("GET, POST");
  }
  switch (req.method) {
    case "GET":
      return reply(200, groupResource(await getScimGroup(id, wantsMembers(params)), base));
    case "PUT":
      await changeScimGroup(id, parseGroup(await body()));
      return reply(200, groupResource(await getScimGroup(id), base));
    case "PATCH":
      // No body: a large group is patched one member at a time.
      await changeScimGroup(id, parseGroupPatch(await body()));
      return reply(204, null);
    case "DELETE":
      await deleteScimGroup(id);
      return reply(204, null);
    default:
      return notAllowed("GET, PUT, PATCH, DELETE");
  }
}

/** A list of documents, or the one with the id in the path. */
function documents(req: Request, docs: { id: string }[], id: string | undefined): Response {
  if (req.method !== "GET") return notAllowed("GET");
  if (id === undefined) return reply(200, listResponse(docs, docs.length, 1));
  const doc = docs.find((d) => d.id.toLowerCase() === id.toLowerCase());
  return doc ? reply(200, doc) : failure(404, `${id} not found.`);
}

let warned = false;

export async function handleScim(path: string[], req: Request): Promise<Response> {
  const config = scimConfig();
  if (!config) {
    if (process.env.SCIM_TOKEN?.trim() && !warned) {
      warned = true;
      console.warn(`[scim] SCIM_TOKEN is shorter than ${MIN_TOKEN_LENGTH} characters, so SCIM stays off.`);
    }
    return failure(404, "SCIM is not turned on for this Kanbun instance.");
  }
  const denied = await refused(req, config);
  if (denied) return denied;

  const base = `${appBaseUrl()}/api/scim/v2`;
  const [resource, id, ...rest] = path;
  try {
    if (rest.length === 0) {
      switch (resource?.toLowerCase()) {
        case "users":
          return await users(req, id, base, config);
        case "groups":
          return await groups(req, id, base);
        case "serviceproviderconfig":
          if (id !== undefined) break;
          return req.method === "GET" ? reply(200, serviceProviderConfig(base)) : notAllowed("GET");
        case "resourcetypes":
          return documents(req, resourceTypes(base), id);
        case "schemas":
          return documents(req, schemas(base), id);
      }
    }
    return failure(404, "There is no such SCIM endpoint.");
  } catch (err) {
    if (err instanceof ScimError) return failure(err.status, err.message, err.scimType);
    console.error("[scim]", err);
    return failure(500, "Something went wrong.");
  }
}
