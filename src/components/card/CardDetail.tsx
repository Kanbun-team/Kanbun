import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db-local";
import { LIVE_CARD } from "@/lib/card-archive";
import { requirePageUser } from "@/auth";
import { getLocale } from "@/lib/get-locale";
import ActionForm from "@/components/ui/ActionForm";
import { buttonClass } from "@/components/ui/button";
import { intlLocale, t } from "@/lib/i18n";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import {
  CardAssignees,
  CardCover,
  CardDeadlineEditor,
  CardDescriptionEditor,
  CardPriorityEditor,
  CardTitleEditor,
} from "@/components/CardEditor";
import Checklist from "@/components/card/Checklist";
import CardAttachments from "@/components/card/CardAttachments";
import { maxAttachmentBytes } from "@/server/attachment-storage";
import { CardBlocks, CardTags } from "@/components/CardTagsBlocks";
import Comments from "@/components/Comments";
import { CardPresence } from "@/components/presence/Presence";
import CardWatchToggle from "@/components/card/CardWatchToggle";
import { deleteCardAction } from "@/server/tasks-actions";
import { duplicateCardAction } from "@/server/copy-actions";
import { archiveCardAction, restoreArchivedCardAction } from "@/server/archive-actions";
import { Archive, ArchiveRestore, Copy, Eye } from "lucide-react";
import { SharedCardBody } from "@/components/share/SharedBoardView";
import { parseMentions } from "@/lib/notifications";
import { activityRule, parseActivityData } from "@/lib/activity";
import { FULL_LIMITS, toOfflineCard, type StoredCard } from "@/lib/offline-card";
import CardOffline from "@/components/card/CardOffline";
import CardCustomFields from "@/components/card/CardCustomFields";
import { fieldPeople, toFieldDefs, withPeople } from "@/lib/custom-fields";
import CardTimeTracking, { type TimeEntryView } from "@/components/card/CardTimeTracking";
import { canDeleteTimeEntry, cardSpentMinutes, runningTimer } from "@/server/time-tracking";

// The card view, shared by the full page (/tasks/[id]/cards/[cardId]) and the
// side panel that opens over the board. In the panel the layout is a single
// column and the panel header provides the way back.
export default async function CardDetail({
  boardId,
  cardId,
  variant,
}: {
  boardId: string;
  cardId: string;
  variant: "page" | "panel";
}) {
  const panel = variant === "panel";
  const me = await requirePageUser();
  let access;
  try {
    access = await loadBoardAccess(boardId, "view");
  } catch {
    notFound();
  }
  const locale = await getLocale();

  const card = await prisma.taskCard.findUnique({
    where: { id: cardId },
    include: {
      column: { select: { name: true, boardId: true } },
      assignees: {
        include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
      },
      tags: { select: { tagId: true } },
      fieldValues: { select: { fieldId: true, value: true } },
      subtasks: {
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        include: { assignee: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
      },
      attachments: {
        orderBy: { createdAt: "asc" },
        include: { uploader: { select: { username: true, displayName: true } } },
      },
      comments: {
        orderBy: { createdAt: "asc" },
        include: { author: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
      },
      blocking: {
        include: {
          blocked: { select: { id: true, title: true } },
        },
      },
      blockedBy: {
        include: {
          blocker: { select: { id: true, title: true } },
        },
      },
    },
  });
  if (!card || card.column.boardId !== boardId) notFound();

  const board = await prisma.board.findUnique({
    where: { id: boardId },
    include: {
      members: {
        where: { user: { deactivatedAt: null } },
        include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
      },
      tags: { orderBy: { position: "asc" } },
      customFields: {
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { id: true, name: true, type: true, options: true },
      },
      columns: {
        orderBy: { position: "asc" },
        // Blocker candidates: cards on the board (archived ones are done).
        include: { cards: { where: LIVE_CARD, orderBy: { position: "asc" }, select: { id: true, title: true } } },
      },
    },
  });
  if (!board) notFound();

  const allCards = board.columns.flatMap((c) =>
    c.cards.map((cc) => ({ id: cc.id, title: cc.title, columnName: c.name }))
  );
  const linkedIds = new Set([
    card.id,
    ...card.blocking.map((b) => b.blocked.id),
    ...card.blockedBy.map((b) => b.blocker.id),
  ]);
  const candidates = allCards.filter((c) => !linkedIds.has(c.id));
  const canManage = canManageBoard(access);
  // Observers read the card and comment; every edit control is left out (and
  // the server refuses the writes anyway, see src/server/board-access.ts).
  const readOnly = !access.canEdit;

  const [recentActivity, mentionedUsers, timeRows, spentMinutes, myTimer] = await Promise.all([
    // The newest 300 entries; the timeline shows them oldest first.
    prisma.cardActivity.findMany({
      where: { cardId: card.id },
      orderBy: { createdAt: "desc" },
      take: 300,
      include: { actor: { select: { username: true, displayName: true } } },
    }),
    // Only names of real accounts are highlighted as mentions.
    prisma.user.findMany({
      where: { username: { in: [...new Set(card.comments.flatMap((c) => parseMentions(c.body)))] } },
      select: { username: true },
    }),
    // Time tracking: the newest 100 entries, the total and your timer.
    prisma.taskTimeEntry.findMany({
      where: { cardId: card.id },
      orderBy: [{ startedAt: "desc" }, { createdAt: "desc" }],
      take: 100,
      include: { user: { select: { username: true, displayName: true } } },
    }),
    cardSpentMinutes(card.id),
    runningTimer(me.id),
  ]);
  const timeEntries: TimeEntryView[] = timeRows.map((e) => ({
    id: e.id,
    minutes: e.minutes,
    startedAt: e.startedAt.toISOString(),
    endedAt: e.endedAt ? e.endedAt.toISOString() : null,
    note: e.note,
    userName: e.user ? (e.user.displayName ?? e.user.username) : null,
    canDelete: canDeleteTimeEntry(access, e),
  }));
  const timeProps = {
    cardId: card.id,
    estimate: card.estimateMinutes,
    spent: spentMinutes,
    entries: timeEntries,
    myTimer: myTimer
      ? { cardId: myTimer.cardId, boardId: myTimer.boardId, cardTitle: myTimer.cardTitle, startedAt: myTimer.startedAt.toISOString() }
      : null,
    locale,
  };

  const activity = recentActivity.toReversed().map((a) => ({
    id: a.id,
    type: a.type,
    data: parseActivityData(a.data),
    createdAt: a.createdAt.toISOString(),
    actor: a.actor,
  }));
  // Automation rule runs that can still be undone: their last history entry
  // gets the Undo button.
  const runIds = [...new Set(activity.map((a) => activityRule(a.data)?.runId).filter((id): id is string => !!id))];
  const undoable = runIds.length
    ? new Set(
        (await prisma.automationRun.findMany({ where: { id: { in: runIds }, undoneAt: null }, select: { id: true } })).map(
          (r) => r.id
        )
      )
    : new Set<string>();
  const lastOfRun = new Map(activity.flatMap((a) => {
    const runId = activityRule(a.data)?.runId;
    return runId && undoable.has(runId) ? [[runId, a.id] as const] : [];
  }));
  const timeline = activity.map((a) => {
    const runId = activityRule(a.data)?.runId;
    return runId && lastOfRun.get(runId) === a.id ? { ...a, undoRunId: runId } : a;
  });
  const members = board.members.map((m) => m.user);
  const customFields = withPeople(toFieldDefs(board.customFields), fieldPeople(members));
  const fieldValues = Object.fromEntries(card.fieldValues.map((v) => [v.fieldId, v.value]));
  const archivedDate = new Intl.DateTimeFormat(intlLocale(locale), { year: "numeric", month: "short", day: "numeric" });
  // Stored on the device for offline reading (CardOffline).
  const offlineRecord: StoredCard = {
    card: toOfflineCard(card, FULL_LIMITS, activity),
    members,
    tags: board.tags.map((tt) => ({ id: tt.id, name: tt.name, color: tt.color })),
    renderedAt: new Date().toISOString(),
    partial: false,
  };

  return (
    <CardOffline record={offlineRecord} userId={me.id} locale={locale} gate={!panel} readOnly={readOnly}>
      <div className="space-y-6">
        <div className="flex items-center justify-between flex-wrap gap-2">
          {panel ? (
            <span className="text-sm text-ink-muted">
              {board.name}, {card.column.name}
            </span>
          ) : (
            <Link href={`/tasks/${boardId}`} className="text-sm text-ink-muted hover:text-ink">
              &larr; {board.name}, {card.column.name}
            </Link>
          )}
          <div className="flex flex-wrap items-center gap-1 sm:ml-auto">
            <CardWatchToggle cardId={card.id} userId={me.id} />
            {!readOnly && !card.archivedAt && (
              <ActionForm action={duplicateCardAction} success={t("cardDuplicatedToast", locale).replace("{title}", () => card.title)}>
                <input type="hidden" name="cardId" value={card.id} />
                <button className={buttonClass("ghost", "sm")}>
                  <Copy size={16} aria-hidden />
                  {t("cardDuplicate", locale)}
                </button>
              </ActionForm>
            )}
            {!readOnly && !card.archivedAt && (
              <ActionForm
                action={archiveCardAction}
                undo
                success={t("cardArchivedToast", locale).replace("{title}", card.title)}
                redirectTo={`/tasks/${boardId}`}
              >
                <input type="hidden" name="cardId" value={card.id} />
                <button className={buttonClass("ghost", "sm")}>
                  <Archive size={16} aria-hidden />
                  {t("cardArchive", locale)}
                </button>
              </ActionForm>
            )}
            {!readOnly && (
              <ActionForm action={deleteCardAction} undo success={t("cardDeleted", locale)} redirectTo={`/tasks/${boardId}`}>
                <input type="hidden" name="cardId" value={card.id} />
                <button className={buttonClass("ghost", "sm", "text-danger hover:text-danger")}>{t("cardDelete", locale)}</button>
              </ActionForm>
            )}
          </div>
        </div>

        {card.archivedAt && (
          <div
            role="note"
            className="flex flex-wrap items-center gap-3 rounded-panel border border-line bg-surface px-4 py-3 text-sm"
          >
            <Archive size={18} aria-hidden className="text-ink-muted shrink-0" />
            <p className="flex-1 min-w-[12rem]">
              {t("cardArchivedNote", locale)
                .replace("{date}", archivedDate.format(card.archivedAt))
                .replace("{column}", card.column.name)}{" "}
              <Link href={`/tasks/${boardId}/archive`} className="underline hover:text-ink">
                {t("archiveTitle", locale)}
              </Link>
            </p>
            {!readOnly && <ActionForm
              action={restoreArchivedCardAction}
              success={t("cardRestoredToast", locale).replace("{title}", card.title).replace("{column}", card.column.name)}
            >
              <input type="hidden" name="cardId" value={card.id} />
              <button className={buttonClass("secondary", "sm")}>
                <ArchiveRestore size={16} aria-hidden />
                {t("cardRestore", locale)}
              </button>
            </ActionForm>}
          </div>
        )}

        {readOnly && (
          <p role="note" className="flex items-center gap-2 rounded-panel border border-line bg-surface px-4 py-2 text-sm text-ink-muted">
            <Eye size={16} aria-hidden className="shrink-0" />
            {t("observerNote", locale)}
          </p>
        )}

        {readOnly ? (
          <h1 className="text-xl font-semibold break-words">{card.title}</h1>
        ) : (
          <CardTitleEditor cardId={card.id} initialTitle={card.title} locale={locale} />
        )}
        <CardPresence boardId={boardId} cardId={card.id} currentUserId={me.id} locale={locale} />

        {readOnly ? (
          <div className="space-y-6">
            <SharedCardBody
              locale={locale}
              attachmentHref={(id) => `/api/attachments/${id}?download=1`}
              card={{
                id: card.id,
                title: card.title,
                columnName: card.column.name,
                description: card.description ?? "",
                priority: card.priority,
                coverColor: card.coverColor,
                deadline: card.deadline ? card.deadline.toISOString() : null,
                assignees: card.assignees.map((a) => a.user.displayName ?? a.user.username),
                tags: board.tags
                  .filter((tt) => card.tags.some((ct) => ct.tagId === tt.id))
                  .map((tt) => ({ id: tt.id, name: tt.name, color: tt.color })),
                checklist: card.subtasks.map((s) => ({
                  id: s.id,
                  title: s.title,
                  done: s.done,
                  dueDate: s.dueDate ? s.dueDate.toISOString().slice(0, 10) : null,
                })),
                attachments: card.attachments.map((a) => ({ id: a.id, fileName: a.fileName, mimeType: a.mimeType, size: a.size })),
                blockedBy: card.blockedBy.map((b) => b.blocker.title),
              }}
            />
            <CardCustomFields cardId={card.id} fields={customFields} values={fieldValues} readOnly locale={locale} />
            <CardTimeTracking {...timeProps} readOnly />
            <section>
              <Comments
                cardId={card.id}
                locale={locale}
                comments={card.comments.map((c) => ({
                  id: c.id,
                  body: c.body,
                  createdAt: c.createdAt.toISOString(),
                  author: c.author,
                  canDelete: c.authorId === me.id,
                }))}
                activity={timeline.map((a) => ({ ...a, undoRunId: undefined }))}
                members={board.members.map((m) => m.user)}
                mentionable={mentionedUsers.map((u) => u.username)}
              />
            </section>
          </div>
        ) : (
        <div className={panel ? "grid gap-6" : "grid lg:grid-cols-3 gap-6"}>
          <div className={panel ? "space-y-6 order-2" : "lg:col-span-2 space-y-6"}>
            <section>
              <h2 className="text-md font-semibold mb-2">
                {t("cardDescription", locale)}
              </h2>
              <CardDescriptionEditor
                cardId={card.id}
                initialDescription={card.description ?? ""}
                locale={locale}
              />
            </section>

            <Checklist
              cardId={card.id}
              items={card.subtasks.map((s) => ({
                id: s.id,
                title: s.title,
                done: s.done,
                dueDate: s.dueDate ? s.dueDate.toISOString().slice(0, 10) : null,
                assignee: s.assignee,
              }))}
              members={board.members.map((m) => m.user)}
              locale={locale}
            />

            <CardAttachments
              cardId={card.id}
              maxBytes={maxAttachmentBytes()}
              locale={locale}
              attachments={card.attachments.map((a) => ({
                id: a.id,
                fileName: a.fileName,
                mimeType: a.mimeType,
                size: a.size,
                width: a.width,
                height: a.height,
                createdAt: a.createdAt.toISOString(),
                uploaderName: a.uploader ? a.uploader.displayName ?? a.uploader.username : null,
                canDelete: a.uploaderId === me.id || canManage,
              }))}
            />

            <section>
              <Comments
                cardId={card.id}
                locale={locale}
                comments={card.comments.map((c) => ({
                  id: c.id,
                  body: c.body,
                  createdAt: c.createdAt.toISOString(),
                  author: c.author,
                  canDelete: c.authorId === me.id || canManage,
                }))}
                activity={timeline}
                members={board.members.map((m) => m.user)}
                mentionable={mentionedUsers.map((u) => u.username)}
              />
            </section>
          </div>

          <aside className={panel ? "space-y-4 order-1" : "space-y-4"}>
            <CardCustomFields cardId={card.id} fields={customFields} values={fieldValues} readOnly={false} locale={locale} />
            <CardTimeTracking {...timeProps} readOnly={false} />
            <div className="bg-surface border border-line rounded-panel divide-y divide-line">
              <div className="p-4 space-y-2">
                <h3 className="text-sm font-medium text-ink-muted">{t("cardPriority", locale)}</h3>
                <CardPriorityEditor cardId={card.id} initialPriority={card.priority} locale={locale} />
              </div>
              <div className="p-4 space-y-2">
                <h3 className="text-sm font-medium text-ink-muted">{t("cardDeadline", locale)}</h3>
                <CardDeadlineEditor
                  cardId={card.id}
                  initialDeadline={card.deadline ? card.deadline.toISOString() : null}
                  locale={locale}
                />
              </div>
              <div className="p-4 space-y-2">
                <h3 className="text-sm font-medium text-ink-muted">{t("cardAssignees", locale)}</h3>
                <CardAssignees
                  cardId={card.id}
                  locale={locale}
                  assignees={card.assignees.map((a) => a.user)}
                  members={board.members.map((m) => m.user)}
                />
              </div>
              <div className="p-4 space-y-2">
                <h3 className="text-sm font-medium text-ink-muted">{t("cardCover", locale)}</h3>
                <CardCover cardId={card.id} initialColor={card.coverColor} locale={locale} />
              </div>
              <div className="p-4 space-y-2">
                <h3 className="text-sm font-medium text-ink-muted">{t("cardTags", locale)}</h3>
                <CardTags
                  cardId={card.id}
                  boardTags={board.tags.map((tt) => ({ id: tt.id, name: tt.name, color: tt.color }))}
                  selectedTagIds={card.tags.map((tt) => tt.tagId)}
                  locale={locale}
                />
              </div>
            </div>
            <section>
              <h3 className="text-md font-semibold mb-2">{t("cardDependencies", locale)}</h3>
              <CardBlocks
                boardId={boardId}
                cardId={card.id}
                blocking={card.blocking.map((b) => ({
                  blockId: b.id,
                  cardId: b.blocked.id,
                  cardTitle: b.blocked.title,
                }))}
                blockedBy={card.blockedBy.map((b) => ({
                  blockId: b.id,
                  cardId: b.blocker.id,
                  cardTitle: b.blocker.title,
                }))}
                candidates={candidates}
                locale={locale}
              />
            </section>
          </aside>
        </div>
        )}
      </div>
    </CardOffline>
  );
}
