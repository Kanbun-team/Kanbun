import Link from "next/link";
import { notFound } from "next/navigation";
import { Archive, ArchiveRestore } from "lucide-react";
import { prisma } from "@/lib/db-local";
import { getLocale } from "@/lib/get-locale";
import { intlLocale, t, tn } from "@/lib/i18n";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import { boardPageTitle } from "@/server/page-title";
import { restoreArchivedCardAction } from "@/server/archive-actions";
import ActionForm from "@/components/ui/ActionForm";
import EmptyState from "@/components/ui/EmptyState";
import Avatar from "@/components/Avatar";
import { buttonClass } from "@/components/ui/button";

export const dynamic = "force-dynamic";

/** Archived cards per page, newest archived first. */
const PAGE_SIZE = 50;

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return boardPageTitle(id, "archiveTitle");
}

// The board's archive: cards taken off the board by hand or by auto-archive,
// with Restore, which puts a card back in its column. Same access as the board.
export default async function ArchivePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  const { id } = await params;
  let access;
  try {
    access = await loadBoardAccess(id, "view");
  } catch {
    notFound();
  }
  const locale = await getLocale();
  const board = await prisma.board.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      autoArchiveAfterDays: true,
      columns: { orderBy: { position: "desc" }, take: 1, select: { name: true } },
    },
  });
  if (!board) notFound();

  const where = { column: { boardId: id }, archivedAt: { not: null } };
  const total = await prisma.taskCard.count({ where });
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const { page: pageParam } = await searchParams;
  const page = Math.min(pages, Math.max(1, Number.parseInt(pageParam ?? "1", 10) || 1));
  const cards = await prisma.taskCard.findMany({
    where,
    orderBy: [{ archivedAt: "desc" }, { id: "asc" }],
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    select: {
      id: true,
      title: true,
      archivedAt: true,
      column: { select: { name: true } },
      assignees: { select: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } } },
    },
  });

  const dateFmt = new Intl.DateTimeFormat(intlLocale(locale), { year: "numeric", month: "short", day: "numeric" });
  const fill = (text: string, vars: Record<string, string>) =>
    Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, v), text);
  const lastColumn = board.columns[0]?.name ?? "";
  const canManage = canManageBoard(access);
  const pageHref = (n: number) => `/tasks/${id}/archive${n > 1 ? `?page=${n}` : ""}`;

  return (
    <div className="space-y-6 max-w-3xl">
      <Link href={`/tasks/${id}`} className="text-sm text-ink-muted hover:text-ink">
        &larr; {board.name}
      </Link>
      <div className="space-y-2">
        <h1 className="text-xl font-semibold">{t("archiveTitle", locale)}</h1>
        <p className="text-sm text-ink-muted max-w-prose">{t("archiveHelp", locale)}</p>
        <p className="text-sm text-ink-muted max-w-prose">
          {board.autoArchiveAfterDays
            ? fill(tn("archiveAutoOn", board.autoArchiveAfterDays, locale), { column: lastColumn })
            : t("archiveAutoOff", locale)}{" "}
          {canManage && (
            <Link href={`/tasks/${id}/settings#auto-archive`} className="underline hover:text-ink">
              {t("archiveAutoSettingsLink", locale)}
            </Link>
          )}
        </p>
      </div>

      {total === 0 ? (
        <EmptyState icon={<Archive size={20} />} title={t("archiveEmptyTitle", locale)}>
          {t("archiveEmptyBody", locale)}
        </EmptyState>
      ) : (
        <section aria-labelledby="archive-list" className="space-y-3">
          <h2 id="archive-list" className="text-sm font-semibold text-ink-muted">
            {tn("archiveCount", total, locale)}
          </h2>
          <ul className="divide-y divide-line rounded-panel border border-line bg-surface">
            {cards.map((card) => (
              <li key={card.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                <div className="flex-1 min-w-[12rem]">
                  <Link href={`/tasks/${id}/cards/${card.id}`} className="font-medium hover:underline break-words">
                    {card.title}
                  </Link>
                  <p className="text-sm text-ink-muted">
                    {fill(t("archiveCardMeta", locale), {
                      column: card.column.name,
                      date: card.archivedAt ? dateFmt.format(card.archivedAt) : "",
                    })}
                  </p>
                </div>
                {card.assignees.length > 0 && (
                  <span className="flex -space-x-1.5">
                    {card.assignees.slice(0, 3).map(({ user }) => (
                      <Avatar key={user.id} src={user.avatarUrl} name={user.displayName ?? user.username} size={24} />
                    ))}
                  </span>
                )}
                {access.canEdit && <ActionForm
                  action={restoreArchivedCardAction}
                  success={fill(t("cardRestoredToast", locale), { title: card.title, column: card.column.name })}
                >
                  <input type="hidden" name="cardId" value={card.id} />
                  <button className={buttonClass("secondary", "sm")}>
                    <ArchiveRestore size={16} aria-hidden />
                    {t("cardRestore", locale)}
                    <span className="sr-only">: {card.title}</span>
                  </button>
                </ActionForm>}
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <nav aria-label={t("archiveTitle", locale)} className="flex items-center justify-between gap-3 text-sm">
              {page > 1 ? (
                <Link href={pageHref(page - 1)} className={buttonClass("secondary", "sm")}>
                  {t("auditNewer", locale)}
                </Link>
              ) : (
                <span />
              )}
              <span className="text-ink-muted tabular-nums">
                {fill(t("auditPage", locale), { page: String(page), pages: String(pages) })}
              </span>
              {page < pages ? (
                <Link href={pageHref(page + 1)} className={buttonClass("secondary", "sm")}>
                  {t("auditOlder", locale)}
                </Link>
              ) : (
                <span />
              )}
            </nav>
          )}
        </section>
      )}
    </div>
  );
}
