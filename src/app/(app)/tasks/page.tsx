import Link from "next/link";
import { visibleBoardsWhere } from "@/server/board-access";
import { cookies } from "next/headers";
import { requirePageUser } from "@/auth";
import { can } from "@/lib/permissions";
import { prisma } from "@/lib/db-local";
import { getLocale } from "@/lib/get-locale";
import { t } from "@/lib/i18n";
import { RECENT_BOARDS_COOKIE, RECENT_BOARDS_SHOWN, parseRecentBoards } from "@/lib/recent-boards";
import BoardCard, { BOARD_GRID_CLASS, type BoardCardData } from "@/components/BoardCard";
import CategorizedBoards from "@/components/CategorizedBoards";
import CreateBoardModal from "@/components/CreateBoardModal";
import CreateCategoryModal from "@/components/CreateCategoryModal";
import EmptyState from "@/components/ui/EmptyState";
import { LayoutDashboard } from "lucide-react";
import { titleMetadata } from "@/server/page-title";
import { boardTileCounts } from "@/server/board-counts";

export const dynamic = "force-dynamic";

export function generateMetadata() {
  return titleMetadata("boardsTitle");
}

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;

export default async function TasksIndexPage() {
  const user = await requirePageUser();
  const locale = await getLocale();
  // Guests see their boards and nothing else of the instance: no people
  // directory, no categories they have no board in, no "New board".
  const isGuest = can.isGuest(user.role);
  const recentIds = parseRecentBoards((await cookies()).get(RECENT_BOARDS_COOKIE)?.value);

  const [boardsRaw, otherUsers, categories, pins] = await Promise.all([
    prisma.board.findMany({
      where: visibleBoardsWhere(user),
      orderBy: [{ archived: "asc" }, { position: "asc" }, { updatedAt: "desc" }],
      select: {
        id: true,
        name: true,
        description: true,
        color: true,
        archived: true,
        categoryId: true,
        position: true,
        columns: { orderBy: { position: "desc" }, select: { id: true } },
        members: {
          where: { user: { deactivatedAt: null } },
          orderBy: [{ addedAt: "asc" }, { userId: "asc" }],
          take: 4,
          select: { user: { select: userSelect } },
        },
        _count: { select: { members: { where: { user: { deactivatedAt: null } } } } },
      },
    }),
    prisma.user.findMany({
      // Guests are invited from board settings, not picked for a new board.
      where: isGuest ? { id: "" } : { id: { not: user.id }, deactivatedAt: null, role: { not: "guest" } },
      orderBy: [{ displayName: "asc" }, { username: "asc" }],
      select: userSelect,
    }),
    prisma.boardCategory.findMany({
      where: isGuest ? { boards: { some: visibleBoardsWhere(user) } } : {},
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      select: { id: true, name: true, color: true },
    }),
    prisma.boardPin.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "asc" },
      select: { boardId: true },
    }),
  ]);

  // Open, overdue and done per board; archived cards count nowhere.
  const counts = await boardTileCounts(boardsRaw);
  const pinned = new Set(pins.map((p) => p.boardId));

  const boards: BoardCardData[] = boardsRaw.map((b) => {
    const count = counts.get(b.id) ?? { open: 0, overdue: 0, done: 0, total: 0 };
    return {
      id: b.id,
      name: b.name,
      description: b.description,
      color: b.color,
      archived: b.archived,
      categoryId: b.categoryId,
      position: b.position,
      pinned: pinned.has(b.id),
      members: b.members.map((m) => m.user),
      membersCount: b._count.members,
      openCount: count.open,
      overdueCount: count.overdue,
      doneCount: count.done,
      totalCount: count.total,
    };
  });

  const byId = new Map(boards.map((b) => [b.id, b]));
  const pinnedBoards = pins.flatMap((p) => byId.get(p.boardId) ?? []);
  const recentBoards = recentIds
    .flatMap((id) => byId.get(id) ?? [])
    .slice(0, RECENT_BOARDS_SHOWN);

  return (
    <div className="space-y-8">
      <header className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-lg font-semibold">{t("boardsTitle", locale)}</h1>
        <div className="flex items-center gap-2 flex-wrap">
          {!isGuest && <CreateCategoryModal locale={locale} />}
          {!isGuest && boards.length > 0 && <CreateBoardModal users={otherUsers} categories={categories} locale={locale} />}
        </div>
      </header>

      {boards.length === 0 && (
        <EmptyState
          icon={<LayoutDashboard size={20} />}
          title={t("homeEmptyTitle", locale)}
          action={isGuest ? undefined : <CreateBoardModal users={otherUsers} categories={categories} locale={locale} />}
        >
          {isGuest ? t("homeEmptyGuest", locale) : t("homeEmpty", locale)}
        </EmptyState>
      )}

      {recentBoards.length > 0 && (
        <section aria-labelledby="home-recent" className="space-y-3">
          <h2 id="home-recent" className="text-md font-semibold px-1">
            {t("homeRecent", locale)}
          </h2>
          <ul className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
            {recentBoards.map((b) => (
              <li key={b.id} className="shrink-0">
                <Link
                  href={`/tasks/${b.id}`}
                  className="flex items-center gap-2 max-w-[16rem] h-9 rounded-card border border-line bg-surface px-3 text-base font-medium hover:border-line-strong transition-colors duration-[120ms]"
                >
                  <span aria-hidden="true" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: b.color }} />
                  <span className="truncate">{b.name}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {pinnedBoards.length > 0 && (
        <section aria-labelledby="home-pinned" className="space-y-3">
          <header className="flex items-center gap-2 px-1 min-h-8">
            <h2 id="home-pinned" className="text-md font-semibold">
              {t("homePinned", locale)}
            </h2>
            <span className="text-sm text-ink-muted tabular-nums">{pinnedBoards.length}</span>
          </header>
          <ul className={BOARD_GRID_CLASS}>
            {pinnedBoards.map((b) => (
              <li key={b.id} className="h-full">
                <BoardCard board={b} locale={locale} muted={b.archived} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <CategorizedBoards boards={boards} categories={categories} users={otherUsers} locale={locale} readOnly={isGuest} />
    </div>
  );
}
