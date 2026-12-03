// Card search over the full-text index: SQLite FTS5 or PostgreSQL text
// search, whichever the database is. Shared by the command palette
// (search-actions.ts) and the REST API (`GET /api/v1/search`), so both find
// the same cards with the same access filter.

import { DbPrisma as Prisma, prisma } from "@/lib/db-local";
import { isPostgres } from "@/lib/db-provider";
import { can } from "@/lib/permissions";
import { visibleBoardsWhere } from "@/server/board-access";
import { buildFtsQuery, buildTsQuery, MARK_END, MARK_START, MAX_QUERY_LENGTH, matchesTerms, searchTerms } from "@/lib/search-query";

export interface SearchUser {
  id: string;
  role: string;
}

export interface CardSearchRow {
  id: string;
  boardId: string;
  boardName: string;
  columnId: string;
  columnName: string;
  title: string;
  archivedAt: Date | string | null;
  descriptionSnippet: string | null;
  commentsSnippet: string | null;
}

type SqlFragment = ReturnType<typeof Prisma.sql>;

/**
 * Only boards the user can open: every board for admins, else boards they are
 * a member of in any role (observers included). The SQL twin of
 * visibleBoardsWhere() in src/server/board-access.ts; it is what keeps guests
 * from finding cards on boards they were not invited to.
 */
function accessFilter(user: SearchUser): SqlFragment {
  return can.isAdmin(user.role)
    ? Prisma.sql``
    : Prisma.sql`AND EXISTS (SELECT 1 FROM "BoardMember" m WHERE m."boardId" = b."id" AND m."userId" = ${user.id})`;
}

/**
 * Cards matching `input` (titles, descriptions, comments; accent-insensitive)
 * on boards the user can open, best match first. Archived boards are left
 * out, like in the board switcher; archived cards are found (`archivedAt`).
 * An input without searchable words finds nothing.
 */
export async function searchCards(
  user: SearchUser,
  input: string,
  page: { take: number; skip: number }
): Promise<CardSearchRow[]> {
  const text = input.slice(0, MAX_QUERY_LENGTH);
  const access = accessFilter(user);
  if (isPostgres()) {
    const tsquery = buildTsQuery(text);
    return tsquery ? searchCardsPostgres(tsquery, access, page) : [];
  }
  const match = buildFtsQuery(text);
  return match ? searchCardsSqlite(match, access, page) : [];
}

/** Boards the user can open whose name has every search word, in board order. */
export async function searchBoards(user: SearchUser, input: string, limit: number) {
  const terms = searchTerms(input.slice(0, MAX_QUERY_LENGTH));
  if (!terms.length) return [];
  const rows = await prisma.board.findMany({
    where: { archived: false, ...visibleBoardsWhere(user) },
    select: { id: true, name: true, color: true },
    orderBy: [{ position: "asc" }, { name: "asc" }],
  });
  return rows.filter((b) => matchesTerms(b.name, terms)).slice(0, limit);
}

// SQLite: the FTS5 table from migration 20261118100000_card_search.
async function searchCardsSqlite(
  match: string,
  access: SqlFragment,
  page: { take: number; skip: number }
): Promise<CardSearchRow[]> {
  // bm25 weights follow the column order: cardId, title, description,
  // comments, folded. A title match ranks above a description or comment.
  // The card id breaks ties, so pages do not overlap.
  return prisma.$queryRaw<CardSearchRow[]>`
    SELECT
      c."id" AS "id",
      b."id" AS "boardId",
      b."name" AS "boardName",
      col."id" AS "columnId",
      col."name" AS "columnName",
      c."title" AS "title",
      c."archivedAt" AS "archivedAt",
      snippet("CardSearch", 2, ${MARK_START}, ${MARK_END}, '…', 12) AS "descriptionSnippet",
      snippet("CardSearch", 3, ${MARK_START}, ${MARK_END}, '…', 12) AS "commentsSnippet"
    FROM "CardSearch" s
    JOIN "TaskCard" c ON c."id" = s."cardId"
    JOIN "BoardColumn" col ON col."id" = c."columnId"
    JOIN "Board" b ON b."id" = col."boardId"
    WHERE "CardSearch" MATCH ${match}
      AND b."archived" = 0
      ${access}
    ORDER BY bm25("CardSearch", 0.0, 10.0, 3.0, 2.0, 1.0), c."id"
    LIMIT ${page.take} OFFSET ${page.skip}
  `;
}

// PostgreSQL: the "CardSearch" table and kanbun_search text search
// configuration (unaccent) from prisma/postgres/search.sql. Title, description
// and comments carry weights A, B and C, so a title match ranks first.
async function searchCardsPostgres(
  tsquery: string,
  access: SqlFragment,
  page: { take: number; skip: number }
): Promise<CardSearchRow[]> {
  const options = `StartSel=${MARK_START}, StopSel=${MARK_END}, MaxWords=24, MinWords=8, ShortWord=2, MaxFragments=1, FragmentDelimiter=…`;
  return prisma.$queryRaw<CardSearchRow[]>`
    WITH q AS (SELECT to_tsquery('kanbun_search', ${tsquery}) AS query)
    SELECT
      c."id" AS "id",
      b."id" AS "boardId",
      b."name" AS "boardName",
      col."id" AS "columnId",
      col."name" AS "columnName",
      c."title" AS "title",
      c."archivedAt" AS "archivedAt",
      ts_headline('kanbun_search', s."description", q.query, ${options}) AS "descriptionSnippet",
      ts_headline('kanbun_search', s."comments", q.query, ${options}) AS "commentsSnippet"
    FROM "CardSearch" s
    CROSS JOIN q
    JOIN "TaskCard" c ON c."id" = s."cardId"
    JOIN "BoardColumn" col ON col."id" = c."columnId"
    JOIN "Board" b ON b."id" = col."boardId"
    WHERE s."document" @@ q.query
      AND b."archived" = false
      ${access}
    ORDER BY ts_rank(s."document", q.query) DESC, c."id"
    LIMIT ${page.take} OFFSET ${page.skip}
  `;
}

/**
 * The description or comment snippet that holds a match, with matched terms
 * wrapped in MARK_START/MARK_END. Null when only the title matched.
 */
export function pickSnippet(row: Pick<CardSearchRow, "descriptionSnippet" | "commentsSnippet">): string | null {
  for (const snippet of [row.descriptionSnippet, row.commentsSnippet]) {
    if (snippet && snippet.includes(MARK_START)) return snippet;
  }
  return null;
}
