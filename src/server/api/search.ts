// REST API: `GET /search?q=`, the command palette's card search (same
// full-text index, same access filter), paginated like the other lists.

import { z } from "zod";
import { MAX_QUERY_LENGTH, parseSnippet, squashWhitespace } from "@/lib/search-query";
import { pickSnippet, searchCards, type CardSearchRow } from "@/server/search";
import type { ApiContext, PageParams } from "./http";

const querySchema = z.object({
  q: z
    .string({ error: "q is required" })
    .trim()
    .min(1, "q is required")
    .max(MAX_QUERY_LENGTH, `q can be at most ${MAX_QUERY_LENGTH} characters`),
});

/**
 * The snippet as plain text, and where the matched words are in it
 * (`[start, end)` offsets in UTF-16 code units, as JavaScript strings count).
 */
export function snippetJson(raw: string | null): { snippet: string | null; highlights: { start: number; end: number }[] } {
  if (!raw) return { snippet: null, highlights: [] };
  let text = "";
  const highlights: { start: number; end: number }[] = [];
  for (const part of parseSnippet(squashWhitespace(raw))) {
    if (part.match) highlights.push({ start: text.length, end: text.length + part.text.length });
    text += part.text;
  }
  return { snippet: text, highlights };
}

function hitJson(row: CardSearchRow) {
  return {
    id: row.id,
    boardId: row.boardId,
    boardName: row.boardName,
    columnId: row.columnId,
    columnName: row.columnName,
    title: row.title,
    archived: row.archivedAt !== null && row.archivedAt !== undefined,
    ...snippetJson(pickSnippet(row)),
  };
}

/** Cards matching `q`, best match first; pass rows to paginate(). */
export async function search(ctx: ApiContext, query: URLSearchParams, page: PageParams) {
  const { q } = querySchema.parse({ q: query.get("q") ?? undefined });
  const rows = await searchCards(ctx.user, q, { take: page.take + 1, skip: page.skip });
  return rows.map(hitJson);
}
