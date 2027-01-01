import Link from "next/link";
import { notFound } from "next/navigation";
import { can } from "@/lib/permissions";
import { requirePageUser } from "@/auth";
import { getLocale } from "@/lib/get-locale";
import { t } from "@/lib/i18n";
import { maxImportBytes } from "@/server/transfer/http";
import ImportBoardForm from "@/components/transfer/ImportBoardForm";
import JiraImportForm from "@/components/transfer/JiraImportForm";
import PlankaImportForm from "@/components/transfer/PlankaImportForm";
import WekanImportForm from "@/components/transfer/WekanImportForm";
import FocalboardImportForm from "@/components/transfer/FocalboardImportForm";
import { prisma } from "@/lib/db-local";
import { titleMetadata } from "@/server/page-title";

export const dynamic = "force-dynamic";

export function generateMetadata() {
  return titleMetadata("importTitle");
}

export default async function ImportBoardPage({ searchParams }: { searchParams: Promise<{ board?: string }> }) {
  const user = await requirePageUser();
  if (!can.useInstance(user.role)) notFound();
  const locale = await getLocale();
  const { board: defaultBoardId } = await searchParams;
  // Boards a Jira, PLANKA, WeKan or Focalboard import may go into: the ones this user manages (owner), or
  // every open board for admins. Same rule as the route (canManageBoard).
  const boards = await prisma.board.findMany({
    where: {
      archived: false,
      ...(can.isAdmin(user.role) ? {} : { members: { some: { userId: user.id, role: "owner" } } }),
    },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  });
  return (
    <div className="space-y-6 max-w-2xl">
      <Link href="/tasks" className="text-sm text-ink-muted hover:text-ink">
        &larr; {t("navBoards", locale)}
      </Link>
      <div>
        <h1 className="text-xl font-semibold">{t("importTitle", locale)}</h1>
        <p className="text-sm text-ink-muted mt-1 max-w-prose">{t("importIntro", locale)}</p>
      </div>
      <ImportBoardForm locale={locale} maxBytes={maxImportBytes()} />
      <section id="jira" className="space-y-3" aria-labelledby="import-jira">
        <div>
          <h2 id="import-jira" className="text-md font-semibold">{t("jiraTitle", locale)}</h2>
          <p className="text-sm text-ink-muted mt-1 max-w-prose">{t("jiraIntro", locale)}</p>
        </div>
        <JiraImportForm locale={locale} maxBytes={maxImportBytes()} boards={boards} defaultBoardId={defaultBoardId} />
      </section>
      <section id="planka" className="space-y-3" aria-labelledby="import-planka">
        <div>
          <h2 id="import-planka" className="text-md font-semibold">{t("plankaTitle", locale)}</h2>
          <p className="text-sm text-ink-muted mt-1 max-w-prose">{t("plankaIntro", locale)}</p>
        </div>
        <PlankaImportForm locale={locale} boards={boards} defaultBoardId={defaultBoardId} />
      </section>
      <section id="wekan" className="space-y-3" aria-labelledby="import-wekan">
        <div>
          <h2 id="import-wekan" className="text-md font-semibold">{t("wekanTitle", locale)}</h2>
          <p className="text-sm text-ink-muted mt-1 max-w-prose">{t("wekanIntro", locale)}</p>
        </div>
        <WekanImportForm locale={locale} maxBytes={maxImportBytes()} boards={boards} defaultBoardId={defaultBoardId} />
      </section>
      <section id="focalboard" className="space-y-3" aria-labelledby="import-focalboard">
        <div>
          <h2 id="import-focalboard" className="text-md font-semibold">{t("focalboardTitle", locale)}</h2>
          <p className="text-sm text-ink-muted mt-1 max-w-prose">{t("focalboardIntro", locale)}</p>
        </div>
        <FocalboardImportForm locale={locale} maxBytes={maxImportBytes()} boards={boards} defaultBoardId={defaultBoardId} />
      </section>
      <section className="text-sm text-ink-muted space-y-2 max-w-prose" aria-labelledby="import-help">
        <h2 id="import-help" className="text-md font-semibold text-ink">{t("importHelpTitle", locale)}</h2>
        <p>{t("importHelpTrello", locale)}</p>
        <p>{t("importHelpKanbun", locale)}</p>
        <p>{t("importHelpJira", locale)}</p>
        <p>{t("importHelpPlanka", locale)}</p>
        <p>{t("importHelpWekan", locale)}</p>
        <p>{t("importHelpFocalboard", locale)}</p>
        <p>{t("importHelpCsv", locale)}</p>
      </section>
    </div>
  );
}
