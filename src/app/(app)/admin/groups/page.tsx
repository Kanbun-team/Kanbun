import { redirect } from "next/navigation";
import { Users } from "lucide-react";
import { requirePageUser } from "@/auth";
import { prisma } from "@/lib/db-local";
import { getLocale } from "@/lib/get-locale";
import { t, tn } from "@/lib/i18n";
import { boardRoleLabel } from "@/lib/labels";
import { BOARD_ROLES, asBoardRole } from "@/lib/permissions";
import ActionForm from "@/components/ui/ActionForm";
import EmptyState from "@/components/ui/EmptyState";
import { buttonClass } from "@/components/ui/button";
import { removeGroupBoardAction, setGroupBoardAction } from "@/server/scim-group-actions";
import { titleMetadata } from "@/server/page-title";

export const dynamic = "force-dynamic";

/** Names listed per group; the count is always complete. */
const SHOWN_MEMBERS = 50;

export function generateMetadata() {
  return titleMetadata("adminGroups");
}

export default async function AdminGroupsPage() {
  const user = await requirePageUser();
  if (user.role !== "admin") redirect("/tasks");
  const locale = await getLocale();

  const [groups, boards] = await Promise.all([
    prisma.scimGroup.findMany({
      orderBy: { displayNameKey: "asc" },
      include: {
        _count: { select: { members: true } },
        members: {
          take: SHOWN_MEMBERS,
          orderBy: { user: { username: "asc" } },
          select: { user: { select: { id: true, username: true, displayName: true } } },
        },
        boards: { orderBy: { board: { name: "asc" } }, include: { board: { select: { id: true, name: true } } } },
      },
    }),
    prisma.board.findMany({ where: { archived: false }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold">{t("adminGroups", locale)}</h1>
        <p className="text-sm text-ink-muted mt-0.5 max-w-prose">{t("adminGroupsIntro", locale)}</p>
      </header>

      {groups.length === 0 && (
        <EmptyState icon={<Users size={20} />} title={t("adminGroupsEmpty", locale)}>
          {t("adminGroupsEmptyBody", locale)}
        </EmptyState>
      )}

      {groups.map((group) => {
        const linked = new Set(group.boards.map((b) => b.boardId));
        const free = boards.filter((b) => !linked.has(b.id));
        const more = group._count.members - group.members.length;
        return (
          <section
            key={group.id}
            aria-labelledby={`group-${group.id}`}
            className="bg-surface border border-line rounded-panel p-4 space-y-4"
          >
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 id={`group-${group.id}`} className="text-md font-semibold break-words min-w-0">{group.displayName}</h2>
              <span className="text-sm text-ink-muted">{tn("boardMembersA11y", group._count.members, locale)}</span>
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold">{t("adminGroupBoards", locale)}</h3>
              {group.boards.length === 0 ? (
                <p className="text-sm text-ink-muted">{t("adminGroupNoBoards", locale)}</p>
              ) : (
                <ul className="divide-y divide-line">
                  {group.boards.map(({ board, role }) => (
                    <li key={board.id} className="py-2 flex flex-wrap items-center gap-3">
                      <span className="basis-full sm:basis-0 sm:flex-1 min-w-0 font-medium break-words">{board.name}</span>
                      <ActionForm action={setGroupBoardAction} success={t("savedToast", locale)} className="flex items-center gap-1.5">
                        <input type="hidden" name="groupId" value={group.id} />
                        <input type="hidden" name="boardId" value={board.id} />
                        <select
                          name="role"
                          // Remounts with the saved role after a change.
                          key={role}
                          defaultValue={asBoardRole(role)}
                          aria-label={t("adminGroupRoleFor", locale).replace("{group}", group.displayName).replace("{board}", board.name)}
                          className="h-8 py-0 text-sm w-auto"
                        >
                          {BOARD_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {boardRoleLabel(r, locale)}
                            </option>
                          ))}
                        </select>
                        <button className={buttonClass("secondary", "sm")}>{t("boardRoleChange", locale)}</button>
                      </ActionForm>
                      <ActionForm
                        action={removeGroupBoardAction}
                        confirm={{
                          title: t("adminGroupUnlinkConfirm", locale).replace("{group}", group.displayName).replace("{board}", board.name),
                          body: t("adminGroupUnlinkBody", locale),
                          confirmLabel: t("adminGroupUnlink", locale),
                          danger: true,
                        }}
                      >
                        <input type="hidden" name="groupId" value={group.id} />
                        <input type="hidden" name="boardId" value={board.id} />
                        <button className={buttonClass("ghost", "sm", "text-danger hover:text-danger")}>
                          {t("adminGroupUnlink", locale)}
                        </button>
                      </ActionForm>
                    </li>
                  ))}
                </ul>
              )}
              {free.length > 0 && (
                <ActionForm
                  action={setGroupBoardAction}
                  success={t("adminGroupLinkedToast", locale)}
                  resetOnSuccess
                  className="flex flex-wrap gap-2"
                >
                  <input type="hidden" name="groupId" value={group.id} />
                  <select name="boardId" required defaultValue="" aria-label={t("auditTarget_board", locale)} className="flex-1 min-w-[10rem]">
                    <option value="" disabled>
                      {t("auditTarget_board", locale)}
                    </option>
                    {free.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                  <select name="role" defaultValue="member" aria-label={t("boardRoleLabel", locale)} className="w-auto">
                    {BOARD_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {boardRoleLabel(r, locale)}
                      </option>
                    ))}
                  </select>
                  <button className={buttonClass("primary")}>{t("adminGroupLink", locale)}</button>
                </ActionForm>
              )}
            </div>

            <div className="space-y-1">
              <h3 className="text-sm font-semibold">{t("adminGroupMembers", locale)}</h3>
              <p className="text-sm text-ink-muted break-words">
                {group.members.length === 0
                  ? t("adminGroupNoMembers", locale)
                  : group.members.map(({ user: u }) => u.displayName ?? u.username).join(", ")}
                {more > 0 && ` ${t("adminGroupMore", locale).replace("{n}", String(more))}`}
              </p>
            </div>
          </section>
        );
      })}
    </div>
  );
}
