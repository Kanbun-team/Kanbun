import http from "node:http";
import type { AddressInfo } from "node:net";

// A small stand-in for a PLANKA 2 server, for the route test and e2e
// (docs/IMPORT_PLANKA.md). It answers the routes the importer calls with
// data shaped like PLANKA 2.3's, and records what was asked.

export const PLANKA_PASSWORD = "planka-secret";
export const PLANKA_TOTP = "123456";
export const PLANKA_API_KEY = "planka-api-key-1234567890";

export interface FakePlankaOptions {
  /** Answer the sign-in with a two-factor step for this login. */
  totpFor?: string;
  /** Answer the sign-in with a terms step for this login. */
  termsFor?: string;
  /** Behave like PLANKA 1 (no /api/bootstrap). */
  v1?: boolean;
  /** Show users' emails, as PLANKA does to admins. */
  emails?: boolean;
}

/** A real 1x1 PNG, served as the cover image. */
export const PLANKA_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);
export const PLANKA_PDF = Buffer.from("%PDF-1.4 brief");

const users = [
  { id: "100", name: "Ada Admin", username: "admin", email: "admin@example.com" },
  { id: "101", name: "Marta Nowak", username: "marta", email: "marta@example.com" },
  { id: "102", name: "Olek Planka", username: "olek_planka", email: "olek@planka.example" },
];

export function plankaBoardAnswer(emails = false) {
  return {
    item: { id: "1", projectId: "10", name: "Website relaunch", position: 65536 },
    included: {
      boardMemberships: [
        { id: "m1", boardId: "1", userId: "100", role: "editor" },
        { id: "m2", boardId: "1", userId: "101", role: "viewer" },
        { id: "m3", boardId: "1", userId: "102", role: "editor" },
      ],
      labels: [
        { id: "l1", boardId: "1", position: 1, name: "Design", color: "lagoon-blue" },
        { id: "l2", boardId: "1", position: 2, name: null, color: "berry-red" },
      ],
      lists: [
        { id: "a", boardId: "1", type: "active", position: 1, name: "To do" },
        { id: "b", boardId: "1", type: "active", position: 2, name: "Doing" },
        { id: "c", boardId: "1", type: "closed", position: 3, name: "Done" },
        { id: "z", boardId: "1", type: "archive", position: null, name: null },
      ],
      cards: [
        {
          id: "c1",
          boardId: "1",
          listId: "a",
          creatorUserId: "101",
          type: "project",
          position: 1,
          name: "Hero illustrations",
          description: "Ask @[Marta Nowak](101) for sketches.",
          dueDate: "2027-01-15T12:00:00.000Z",
          isDueCompleted: false,
          stopwatch: { startedAt: null, total: 5400 },
          commentsTotal: 2,
          coverAttachmentId: "901",
          createdAt: "2026-11-02T09:00:00.000Z",
        },
        {
          id: "c2",
          boardId: "1",
          listId: "b",
          creatorUserId: "100",
          type: "project",
          position: 1,
          name: "Write the copy",
          description: null,
          dueDate: null,
          stopwatch: null,
          commentsTotal: 0,
          createdAt: "2026-11-03T09:00:00.000Z",
        },
        {
          id: "c3",
          boardId: "1",
          listId: "c",
          creatorUserId: "100",
          type: "project",
          position: 1,
          name: "Pick a font",
          description: "Done.",
          dueDate: null,
          stopwatch: null,
          commentsTotal: 0,
          createdAt: "2026-11-01T09:00:00.000Z",
        },
      ],
      cardMemberships: [
        { id: "cm1", cardId: "c1", userId: "101" },
        { id: "cm2", cardId: "c1", userId: "102" },
        { id: "cm3", cardId: "c2", userId: "100" },
      ],
      cardLabels: [
        { id: "cl1", cardId: "c1", labelId: "l1" },
        { id: "cl2", cardId: "c1", labelId: "l2" },
      ],
      taskLists: [
        { id: "t1", cardId: "c1", position: 1, name: "Sketches" },
        { id: "t2", cardId: "c1", position: 2, name: "Final" },
      ],
      tasks: [
        { id: "k1", taskListId: "t1", position: 1, name: "Pencil", isCompleted: true, assigneeUserId: "101" },
        { id: "k2", taskListId: "t2", position: 1, name: "Colour", isCompleted: false, assigneeUserId: null },
      ],
      customFieldGroups: [
        { id: "g1", boardId: "1", cardId: null, baseCustomFieldGroupId: null, position: 1, name: "Client" },
        { id: "g2", boardId: null, cardId: "c1", baseCustomFieldGroupId: "bg1", position: 1, name: null },
      ],
      customFields: [
        { id: "f1", customFieldGroupId: "g1", position: 1, name: "Contact", showOnFrontOfCard: true },
        { id: "f2", customFieldGroupId: "g1", position: 2, name: "Budget", showOnFrontOfCard: false },
      ],
      customFieldValues: [
        { id: "v1", cardId: "c1", customFieldGroupId: "g1", customFieldId: "f1", content: "Jan Kowalski" },
        { id: "v2", cardId: "c1", customFieldGroupId: "g2", customFieldId: "bf1", content: "Q1" },
      ],
      users: users.map((u) => (emails ? u : { ...u, email: undefined })),
      attachments: [
        { id: "900", cardId: "c1", type: "link", name: "Moodboard", data: { url: "https://example.com/mood" } },
        { id: "902", cardId: "c1", type: "file", name: "Brief.pdf", data: { url: "http://planka/attachments/902/download/brief.pdf", size: PLANKA_PDF.length, mimeType: "application/pdf" } },
        { id: "901", cardId: "c1", type: "file", name: "logo.png", data: { url: "http://planka/attachments/901/download/logo.png", size: PLANKA_PNG.length, mimeType: "image/png" } },
        { id: "903", cardId: "c2", type: "file", name: "Walkthrough.mp4", data: { url: "http://planka/attachments/903/download/walkthrough.mp4", size: 900 * 1024 * 1024, mimeType: "video/mp4" } },
        // Gone from PLANKA's storage: the download answers 404.
        { id: "904", cardId: "c3", type: "file", name: "old.txt", data: { url: "http://planka/attachments/904/download/old.txt", size: 10, mimeType: "text/plain" } },
      ],
      projects: [{ id: "10", name: "Marketing" }],
    },
  };
}

const projectsAnswer = {
  items: [{ id: "10", name: "Marketing" }],
  included: {
    boards: [
      { id: "1", projectId: "10", name: "Website relaunch", position: 1 },
      { id: "2", projectId: "10", name: "Newsletter", position: 2 },
    ],
    baseCustomFieldGroups: [{ id: "bg1", projectId: "10", name: "Planning" }],
    customFields: [{ id: "bf1", baseCustomFieldGroupId: "bg1", position: 1, name: "Quarter", showOnFrontOfCard: false }],
  },
};

const comments = [
  { id: "co2", cardId: "c1", userId: "102", text: "Sketches are in.", createdAt: "2026-11-05T10:00:00.000Z" },
  { id: "co1", cardId: "c1", userId: "101", text: "Started on this.", createdAt: "2026-11-04T10:00:00.000Z" },
];

export interface FakePlanka {
  url: string;
  calls: string[];
  /** Tokens deleted with DELETE /api/access-tokens/me. */
  signedOut: string[];
  close: () => Promise<void>;
}

export async function startFakePlanka(opts: FakePlankaOptions = {}): Promise<FakePlanka> {
  const calls: string[] = [];
  const signedOut: string[] = [];
  let tokens = 0;
  const valid = new Set<string>();

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://planka");
      const route = `${req.method} ${url.pathname}`;
      calls.push(`${route}${url.search}`);
      const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, string>) : {};
      const json = (status: number, value: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(value));
      };
      const issue = () => {
        const token = `token-${++tokens}`;
        valid.add(token);
        return json(200, { item: token });
      };

      if (opts.v1) {
        if (route === "GET /api/config") return json(200, { item: { oidc: null, allowAllToCreateProjects: true } });
        res.writeHead(200, { "Content-Type": "text/html" });
        return res.end("<!doctype html><title>PLANKA</title>");
      }
      if (route === "GET /api/bootstrap") return json(200, { item: { version: "2.3.1", termsLanguages: ["en-US"] } });
      if (route === "POST /api/access-tokens") {
        if (body.password !== PLANKA_PASSWORD) return json(401, { code: "E_UNAUTHORIZED", message: "Invalid credentials" });
        if (body.emailOrUsername === opts.termsFor) {
          return json(403, { code: "E_FORBIDDEN", message: "Terms acceptance required", pendingToken: "pending-terms", step: "accept-terms" });
        }
        if (body.emailOrUsername === opts.totpFor) {
          return json(403, { code: "E_FORBIDDEN", message: "TOTP verification required", pendingToken: "pending-totp", step: "verify-totp" });
        }
        return issue();
      }
      if (route === "POST /api/access-tokens/verify-totp") {
        if (body.pendingToken !== "pending-totp" || body.code !== PLANKA_TOTP) return json(401, { code: "E_UNAUTHORIZED", message: "Invalid code" });
        return issue();
      }
      if (route === "POST /api/access-tokens/revoke-pending-token") return json(200, { item: null });

      // Files are served outside /api; PLANKA reads the token from a cookie there.
      const file = /^GET \/attachments\/(\d+)\/download\/([^/]+)$/.exec(route);
      if (file) {
        const cookie = /(?:^|;\s*)accessToken=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
        if (!((cookie && valid.has(cookie)) || req.headers["x-api-key"] === PLANKA_API_KEY)) return json(404, { code: "E_NOT_FOUND" });
        const body = file[1] === "901" && file[2] === "logo.png" ? PLANKA_PNG : file[1] === "902" && file[2] === "brief.pdf" ? PLANKA_PDF : null;
        if (!body) return json(404, { code: "E_NOT_FOUND" });
        res.writeHead(200, { "Content-Type": file[1] === "901" ? "image/png" : "application/pdf", "Content-Length": body.length });
        return res.end(body);
      }

      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
      const authed = (bearer && valid.has(bearer)) || req.headers["x-api-key"] === PLANKA_API_KEY;
      if (!authed) return json(401, { code: "E_UNAUTHORIZED", message: "Access token is missing" });

      if (route === "DELETE /api/access-tokens/me") {
        if (!bearer) return json(404, { code: "E_NOT_FOUND" });
        valid.delete(bearer);
        signedOut.push(bearer);
        return json(200, { item: bearer });
      }
      if (route === "GET /api/projects") return json(200, projectsAnswer);
      if (route === "GET /api/boards/1") return json(200, plankaBoardAnswer(!!opts.emails));
      if (route === "GET /api/boards/2") {
        return json(200, { item: { id: "2", projectId: "10", name: "Newsletter" }, included: { lists: [], cards: [], users: [] } });
      }
      const m = /^GET \/api\/cards\/(\w+)\/comments$/.exec(route);
      if (m) {
        return json(200, {
          items: comments.filter((c) => c.cardId === m[1]),
          included: { users: users.filter((u) => u.id === "101" || u.id === "102").map((u) => (opts.emails ? u : { ...u, email: undefined })) },
        });
      }
      return json(404, { code: "E_NOT_FOUND", message: "Not found" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    signedOut,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
