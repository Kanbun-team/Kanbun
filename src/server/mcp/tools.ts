// The tools the MCP endpoint offers: find, read, create, move, change and
// comment on cards. Each one calls the REST API's service layer
// (src/server/api/service.ts), so it follows the same permission rules, writes
// the same card history, notifies the same people, fires the same webhooks
// and runs the same rules as the API and the UI. Nothing here deletes.

import { z, ZodError } from "zod";
import { prisma } from "@/lib/db-local";
import { ActionError } from "@/lib/action-result";
import { PRIORITIES } from "@/lib/labels";
import { scopeAllows, type TokenScope } from "@/lib/api-tokens";
import { appBaseUrl } from "@/server/email";
import { ApiError, paginate, type ApiContext, type PageParams } from "@/server/api/http";
import { search } from "@/server/api/search";
import { addComment, createCard, getBoard, getCard, listBoards, listCards, listComments, updateCard } from "@/server/api/service";
import { userRefSelect, userRef } from "@/server/api/serialize";

type Json = Record<string, unknown>;

export interface ToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

interface ToolDef {
  name: string;
  title: string;
  description: string;
  scope: TokenScope;
  inputSchema: Json;
  annotations: ToolAnnotations;
  run(ctx: ApiContext, args: Json): Promise<unknown>;
}

const id = (description: string) => ({ type: "string", minLength: 1, description });
const limitProp = { type: "integer", minimum: 1, maximum: 100, description: "How many to return, 1 to 100 (default 25)." };
const cursorProp = { type: "string", description: "The nextCursor of the previous page, to get the next one." };

function object(properties: Json, required: string[] = []): Json {
  return { type: "object", properties, required, additionalProperties: false };
}

const read = (title: string): ToolAnnotations => ({
  title,
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});
const write = (title: string, idempotent: boolean): ToolAnnotations => ({
  title,
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: idempotent,
  openWorldHint: false,
});

/** Paging for the list tools, with the same opaque cursor as the REST API. */
const pageArgs = z.object({
  limit: z.number().int().min(1).max(100).optional(),
  cursor: z.string().max(200).optional(),
});
function page(args: z.infer<typeof pageArgs>): PageParams {
  let skip = 0;
  if (args.cursor) {
    const decoded = Number(Buffer.from(args.cursor, "base64url").toString("utf8").replace(/^o:/, ""));
    if (!Number.isInteger(decoded) || decoded < 0) throw new ApiError(422, "validation_failed", "cursor is not valid.");
    skip = decoded;
  }
  return { take: args.limit ?? 25, skip };
}
function paged<T>(rows: T[], p: PageParams, key: string) {
  const { data, next } = paginate(rows, p);
  return { [key]: data, nextCursor: next };
}

const cardUrl = (boardId: string, cardId: string) => `${appBaseUrl()}/tasks/${boardId}/cards/${cardId}`;
function withUrl<T extends { id: string; boardId: string }>(card: T) {
  return { ...card, url: cardUrl(card.boardId, card.id) };
}

const priorityProp = { type: "string", enum: [...PRIORITIES], description: "The card's priority." };
const deadlineProp = {
  type: ["string", "null"],
  description: "The deadline as YYYY-MM-DD, or null to clear it.",
};

export const TOOLS: ToolDef[] = [
  {
    name: "list_boards",
    title: "List boards",
    description: "Lists the boards the token's owner can open, with their ids. Start here to find a board.",
    scope: "read",
    inputSchema: object({ limit: limitProp, cursor: cursorProp }),
    annotations: read("List boards"),
    async run(ctx, args) {
      const p = page(pageArgs.parse(args));
      return paged(await listBoards(ctx, p), p, "boards");
    },
  },
  {
    name: "get_board",
    title: "Get a board",
    description:
      "One board with its columns (in order, with WIP limits), tags and members. Use the column, tag and member ids with create_card, move_card and update_card.",
    scope: "read",
    inputSchema: object({ boardId: id("The board's id.") }, ["boardId"]),
    annotations: read("Get a board"),
    async run(ctx, args) {
      const { boardId } = z.object({ boardId: z.string().min(1) }).parse(args);
      const board = await getBoard(ctx, boardId);
      const members = await prisma.boardMember.findMany({
        where: { boardId, user: { deactivatedAt: null } },
        select: { role: true, user: { select: userRefSelect } },
        orderBy: { user: { username: "asc" } },
      });
      return { ...board, members: members.map((m) => ({ ...userRef(m.user)!, role: m.role })) };
    },
  },
  {
    name: "search_cards",
    title: "Search cards",
    description:
      "Full-text search over the titles, descriptions and comments of every card the token's owner can see, best match first. Returns each card's id, board and column, and a snippet.",
    scope: "read",
    inputSchema: object({ query: { type: "string", minLength: 1, maxLength: 200, description: "Words to look for." }, limit: limitProp, cursor: cursorProp }, ["query"]),
    annotations: read("Search cards"),
    async run(ctx, args) {
      const a = pageArgs.extend({ query: z.string() }).parse(args);
      const p = page(a);
      const hits = await search(ctx, new URLSearchParams({ q: a.query }), p);
      return paged(hits.map((h) => ({ ...h, url: cardUrl(h.boardId, h.id) })), p, "cards");
    },
  },
  {
    name: "list_cards",
    title: "List cards on a board",
    description:
      "The cards on one board in board order, optionally only one column, assignee or tag. Archived cards are left out unless archived is true.",
    scope: "read",
    inputSchema: object(
      {
        boardId: id("The board's id."),
        columnId: id("Only cards in this column."),
        assignee: { type: "string", description: "Only cards assigned to this user (id or username)." },
        tag: { type: "string", description: "Only cards with this tag (id or name)." },
        archived: { type: "boolean", description: "true lists only archived cards (default false)." },
        limit: limitProp,
        cursor: cursorProp,
      },
      ["boardId"]
    ),
    annotations: read("List cards on a board"),
    async run(ctx, args) {
      const a = pageArgs
        .extend({
          boardId: z.string().min(1),
          columnId: z.string().min(1).optional(),
          assignee: z.string().min(1).optional(),
          tag: z.string().min(1).optional(),
          archived: z.boolean().optional(),
        })
        .parse(args);
      const q = new URLSearchParams({ archived: a.archived ? "true" : "false" });
      if (a.columnId) q.set("column", a.columnId);
      if (a.assignee) q.set("assignee", a.assignee);
      if (a.tag) q.set("tag", a.tag);
      const p = page(a);
      return paged((await listCards(ctx, a.boardId, q, p)).map(withUrl), p, "cards");
    },
  },
  {
    name: "get_card",
    title: "Get a card",
    description: "One card with its description, assignees, tags, deadline and custom field values, and its latest comments.",
    scope: "read",
    inputSchema: object({ cardId: id("The card's id.") }, ["cardId"]),
    annotations: read("Get a card"),
    async run(ctx, args) {
      const { cardId } = z.object({ cardId: z.string().min(1) }).parse(args);
      const card = await getCard(ctx, cardId);
      const total = await prisma.taskCardComment.count({ where: { cardId } });
      const skip = Math.max(0, total - 20);
      const comments = await listComments(ctx, cardId, { take: 20, skip });
      return { ...withUrl(card), comments: comments.slice(0, 20), commentCount: total };
    },
  },
  {
    name: "create_card",
    title: "Create a card",
    description: "Adds a card to a column of a board, at the bottom unless a position is given. Needs a token with the write scope.",
    scope: "write",
    inputSchema: object(
      {
        boardId: id("The board's id."),
        columnId: id("The column to add the card to (from get_board)."),
        title: { type: "string", minLength: 1, maxLength: 200, description: "The card's title." },
        description: { type: "string", maxLength: 20000, description: "The card's description (Markdown)." },
        priority: priorityProp,
        deadline: deadlineProp,
        position: { type: "integer", minimum: 0, description: "0 puts the card at the top of the column." },
        assigneeIds: { type: "array", items: { type: "string" }, maxItems: 50, description: "Member ids (from get_board)." },
        tagIds: { type: "array", items: { type: "string" }, maxItems: 50, description: "Tag ids (from get_board)." },
      },
      ["boardId", "columnId", "title"]
    ),
    annotations: write("Create a card", false),
    async run(ctx, args) {
      const { boardId, ...body } = z.object({ boardId: z.string().min(1) }).passthrough().parse(args);
      return withUrl(await createCard(ctx, boardId, body));
    },
  },
  {
    name: "move_card",
    title: "Move a card",
    description:
      "Moves a card to another column of its board, or to another position in its column. Rules that run when a card enters a column run as they do on the board.",
    scope: "write",
    inputSchema: object(
      {
        cardId: id("The card's id."),
        columnId: id("The column to move the card to (from get_board)."),
        position: { type: "integer", minimum: 0, description: "0 is the top of the column; left out, the card goes to the bottom." },
      },
      ["cardId", "columnId"]
    ),
    annotations: write("Move a card", true),
    async run(ctx, args) {
      const a = z
        .object({ cardId: z.string().min(1), columnId: z.string().min(1), position: z.number().int().min(0).optional() })
        .strict()
        .parse(args);
      return withUrl(await updateCard(ctx, a.cardId, { columnId: a.columnId, position: a.position }));
    },
  },
  {
    name: "update_card",
    title: "Change a card",
    description:
      "Changes a card's title, description, priority, deadline, assignees or tags, or archives or restores it. Only the fields given change; assigneeIds and tagIds replace the whole list.",
    scope: "write",
    inputSchema: object(
      {
        cardId: id("The card's id."),
        title: { type: "string", minLength: 1, maxLength: 200 },
        description: { type: ["string", "null"], maxLength: 20000, description: "Markdown, or null to clear it." },
        priority: priorityProp,
        deadline: deadlineProp,
        assigneeIds: { type: "array", items: { type: "string" }, maxItems: 50, description: "Member ids; replaces the assignees." },
        tagIds: { type: "array", items: { type: "string" }, maxItems: 50, description: "Tag ids; replaces the tags." },
        archived: { type: "boolean", description: "true archives the card, false restores it." },
      },
      ["cardId"]
    ),
    annotations: write("Change a card", true),
    async run(ctx, args) {
      const { cardId, ...body } = z
        .object({
          cardId: z.string().min(1),
          title: z.unknown().optional(),
          description: z.unknown().optional(),
          priority: z.unknown().optional(),
          deadline: z.unknown().optional(),
          assigneeIds: z.unknown().optional(),
          tagIds: z.unknown().optional(),
          archived: z.unknown().optional(),
        })
        .strict()
        .parse(args);
      return withUrl(await updateCard(ctx, cardId, body));
    },
  },
  {
    name: "add_comment",
    title: "Comment on a card",
    description:
      "Adds a comment to a card, signed by the token's owner. Watchers are notified as usual. Observers of a board may comment too.",
    scope: "write",
    inputSchema: object(
      {
        cardId: id("The card's id."),
        body: { type: "string", minLength: 1, maxLength: 5000, description: "The comment (Markdown)." },
      },
      ["cardId", "body"]
    ),
    annotations: write("Comment on a card", false),
    async run(ctx, args) {
      const { cardId, body } = z.object({ cardId: z.string().min(1), body: z.unknown() }).strict().parse(args);
      return (await addComment(ctx, cardId, { body })).comment;
    },
  },
];

/** The tools a token may use: a read-only token does not see the write tools. */
export function toolsFor(scopes: string): ToolDef[] {
  return TOOLS.filter((t) => scopeAllows(scopes, t.scope));
}

export function toolListing(t: ToolDef) {
  return { name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations };
}

/** A tool result: the data as JSON text, and as structuredContent. */
function ok(data: unknown) {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data as Json, isError: false };
}
function toolError(message: string) {
  return { content: [{ type: "text", text: message }], isError: true };
}

/**
 * Runs a tool for the token's owner. Errors the assistant can act on (no
 * access, not found, invalid arguments) come back as a result with isError,
 * as MCP asks; anything else is thrown.
 */
export async function callTool(ctx: ApiContext, tool: ToolDef, args: Json) {
  try {
    return ok(await tool.run(ctx, args));
  } catch (err) {
    if (err instanceof ZodError) {
      return toolError(
        "Invalid arguments: " + err.issues.map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; ")
      );
    }
    if (err instanceof ApiError) {
      const details = err.details === undefined ? "" : ` ${JSON.stringify(err.details)}`;
      return toolError(`${err.message}${details}`);
    }
    if (err instanceof ActionError) {
      if (err.code === "forbidden") return toolError("You do not have access to this.");
      if (err.code === "notFound") return toolError("Not found.");
      return toolError(`The request can not be processed (${err.code}).`);
    }
    throw err;
  }
}
