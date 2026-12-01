"use server";

import { requireUser } from "@/auth";
import type { ActionResult } from "@/lib/action-result";
import { safeAction } from "./safe-action";
import { buildFtsQuery, MAX_QUERY_LENGTH } from "@/lib/search-query";
import { pickSnippet, searchBoards, searchCards } from "./search";

export interface SearchBoardHit {
  id: string;
  name: string;
  color: string;
}

export interface SearchCardHit {
  id: string;
  boardId: string;
  boardName: string;
  columnName: string;
  title: string;
  /** Archived cards are found too (they are off the board, not gone). */
  archived: boolean;
  /** Text around the match in the description or a comment, with matched
   * terms wrapped in MARK_START/MARK_END. Null when only the title matched. */
  snippet: string | null;
}

export interface SearchResults {
  boards: SearchBoardHit[];
  cards: SearchCardHit[];
}

const BOARD_LIMIT = 5;
const CARD_LIMIT = 20;

// Cards and boards the current user can open: admins see every board, members
// only boards they belong to. Archived boards are left out, like in the board
// switcher. Archived cards are found and marked (`archived`). The queries are
// in src/server/search.ts, shared with the REST API.
export async function searchAction(query: string): Promise<ActionResult<SearchResults>> {
  return safeAction(async () => {
    const user = await requireUser();
    const input = typeof query === "string" ? query.slice(0, MAX_QUERY_LENGTH) : "";
    if (!buildFtsQuery(input)) return { boards: [], cards: [] };
    const boards = await searchBoards(user, input, BOARD_LIMIT);
    const rows = await searchCards(user, input, { take: CARD_LIMIT, skip: 0 });
    const cards: SearchCardHit[] = rows.map((row) => ({
      id: row.id,
      boardId: row.boardId,
      boardName: row.boardName,
      columnName: row.columnName,
      title: row.title,
      archived: row.archivedAt !== null && row.archivedAt !== undefined,
      snippet: pickSnippet(row),
    }));
    return { boards, cards };
  });
}
