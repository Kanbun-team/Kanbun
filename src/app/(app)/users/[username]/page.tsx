import Link from "next/link";
import { notFound } from "next/navigation";
import Avatar from "@/components/Avatar";
import DeviceIcon from "@/components/DeviceIcon";
import Heatmap from "@/components/Heatmap";
import { auth } from "@/auth";
import { can } from "@/lib/permissions";
import { canSeeUser } from "@/server/board-access";
import { prisma } from "@/lib/db-local";
import { LIVE_CARD } from "@/lib/card-archive";
import { getLocale } from "@/lib/get-locale";
import { t, formatDateTime } from "@/lib/i18n";
import { isOnline, onlineSince, type DeviceType } from "@/lib/sessions";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ username: string }> }) {
  const { username } = await params;
  const session = await auth();
  if (!session?.user?.id) return {};
  const user = await prisma.user.findUnique({
    where: { username: username.toLowerCase() },
    select: { id: true, username: true, displayName: true },
  });
  if (!user || !(await canSeeUser(session.user, user.id))) return {};
  return { title: user.displayName ?? user.username };
}

export default async function ProfilePage({
  params,
}: {
  params: Promise<{ username: string }>;
}) {
  const { username } = await params;
  const session = await auth();
  const me = session?.user;
  const locale = await getLocale();

  const user = await prisma.user.findUnique({
    where: { username: username.toLowerCase() },
    select: {
      id: true,
      username: true,
      displayName: true,
      avatarUrl: true,
      role: true,
      createdAt: true,
    },
  });
  if (!user) notFound();
  if (!me?.id) notFound();
  // Guests only see people they share a board with, and only what happened
  // on those boards (see docs/ROLES.md).
  if (!(await canSeeUser(me, user.id))) notFound();
  const guestBoards = can.isGuest(me.role) ? (await prisma.boardMember.findMany({ where: { userId: me.id }, select: { boardId: true } })).map((m) => m.boardId) : null;
  const onCards = guestBoards ? { column: { boardId: { in: guestBoards } } } : {};
  const onBoards = guestBoards ? { boardId: { in: guestBoards } } : {};

  const lastSession = await prisma.userSession.findFirst({
    where: { userId: user.id },
    orderBy: { lastSeenAt: "desc" },
  });

  const oneYearAgo = new Date();
  oneYearAgo.setDate(oneYearAgo.getDate() - 365);

  const [counters, assignedNow, latestMoves, latestComments, moves365, comments365, subs365] = await Promise.all([
    Promise.all([
      // Archived cards are off their boards: not counted as current work.
      prisma.taskCardAssignee.count({ where: { userId: user.id, card: { ...LIVE_CARD, ...onCards } } }),
      prisma.taskCardComment.count({ where: { authorId: user.id, card: onCards } }),
      prisma.taskCardMoveEvent.count({ where: { userId: user.id, ...onBoards } }),
      prisma.taskSubtask.count({ where: { completedById: user.id, card: onCards } }),
    ]),
    prisma.taskCardAssignee.findMany({
      where: { userId: user.id, card: { ...LIVE_CARD, ...onCards } },
      take: 10,
      orderBy: { card: { updatedAt: "desc" } },
      include: {
        card: {
          select: {
            id: true,
            title: true,
            priority: true,
            column: { select: { boardId: true, name: true, board: { select: { name: true } } } },
          },
        },
      },
    }),
    prisma.taskCardMoveEvent.findMany({
      where: { userId: user.id, ...onBoards },
      take: 10,
      orderBy: { createdAt: "desc" },
    }),
    prisma.taskCardComment.findMany({
      where: { authorId: user.id, card: onCards },
      take: 10,
      orderBy: { createdAt: "desc" },
      include: { card: { select: { id: true, title: true, column: { select: { boardId: true } } } } },
    }),
    prisma.taskCardMoveEvent.findMany({
      where: { userId: user.id, createdAt: { gte: oneYearAgo }, ...onBoards },
      select: { createdAt: true },
    }),
    prisma.taskCardComment.findMany({
      where: { authorId: user.id, createdAt: { gte: oneYearAgo }, card: onCards },
      select: { createdAt: true },
    }),
    prisma.taskSubtask.findMany({
      where: { completedById: user.id, completedAt: { gte: oneYearAgo, not: null }, card: onCards },
      select: { completedAt: true },
    }),
  ]);

  const [assignedCount, commentsCount, movesCount, subtasksCount] = counters;

  const buckets = new Map<string, { date: string; total: number; moves: number; comments: number; subtasks: number }>();
  function add(date: Date, kind: "moves" | "comments" | "subtasks") {
    const key = date.toISOString().slice(0, 10);
    let b = buckets.get(key);
    if (!b) {
      b = { date: key, total: 0, moves: 0, comments: 0, subtasks: 0 };
      buckets.set(key, b);
    }
    b[kind] += 1;
    b.total += 1;
  }
  moves365.forEach((m) => add(m.createdAt, "moves"));
  comments365.forEach((c) => add(c.createdAt, "comments"));
  subs365.forEach((s) => s.completedAt && add(s.completedAt, "subtasks"));

  const isSelf = me?.id === user.id;
  const isAdmin = me?.role === "admin";
  const showSessions = isSelf || isAdmin;

  const activeSessions = showSessions
    ? await prisma.userSession.findMany({
        where: {
          userId: user.id,
          lastSeenAt: { gte: onlineSince() },
        },
        orderBy: { lastSeenAt: "desc" },
      })
    : [];
  const recentSessions = showSessions
    ? await prisma.userSession.findMany({
        where: { userId: user.id },
        orderBy: { lastSeenAt: "desc" },
        take: 10,
      })
    : [];

  const online = isOnline(lastSession?.lastSeenAt);

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4 flex-wrap">
        <Avatar src={user.avatarUrl} name={user.displayName ?? user.username} size={64} online={online} />
        <div>
          <h1 className="text-xl font-semibold">{user.displayName ?? user.username}</h1>
          <div className="text-sm text-ink-muted">@{user.username}</div>
          <div className="text-xs text-ink-muted">
            {online ? t("online", locale) : `${t("lastSeen", locale)}: ${lastSession ? formatDateTime(lastSession.lastSeenAt, locale) : t("none", locale)}`}
          </div>
        </div>
      </div>

      <section className="grid sm:grid-cols-4 gap-3">
        <Counter label={t("cardsCount", locale)} value={assignedCount} />
        <Counter label={t("commentsCount", locale)} value={commentsCount} />
        <Counter label={t("movesCount", locale)} value={movesCount} />
        <Counter label={t("subtasksCount", locale)} value={subtasksCount} />
      </section>

      <section className="bg-surface border border-line rounded-panel p-4">
        <h2 className="text-md font-semibold mb-3">{t("profileHeatmap", locale)}</h2>
        <Heatmap
          startDate={oneYearAgo}
          endDate={new Date()}
          buckets={Array.from(buckets.values())}
          locale={locale}
        />
      </section>

      <section className="bg-surface border border-line rounded-panel p-4">
        <h2 className="text-md font-semibold mb-3">{t("profileAssignedNow", locale)}</h2>
        {assignedNow.length === 0 ? (
          <p className="text-sm text-ink-muted">{t("none", locale)}</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {assignedNow.map((a) => (
              <li key={a.cardId} className="flex items-center justify-between gap-2">
                <Link
                  href={`/tasks/${a.card.column.boardId}/cards/${a.card.id}`}
                  className="hover:underline truncate"
                >
                  {a.card.title}
                </Link>
                <span className="text-xs text-ink-muted shrink-0">
                  {a.card.column.board.name} / {a.card.column.name}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="grid sm:grid-cols-2 gap-4">
        <section className="bg-surface border border-line rounded-panel p-4">
          <h2 className="text-md font-semibold mb-3">{t("profileLatestMoves", locale)}</h2>
          {latestMoves.length === 0 ? (
            <p className="text-sm text-ink-muted">{t("none", locale)}</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {latestMoves.map((m) => (
                <li key={m.id}>
                  <Link
                    href={`/tasks/${m.boardId}/cards/${m.cardId}`}
                    className="hover:underline truncate block"
                  >
                    {m.cardTitle}
                  </Link>
                  <div className="text-xs text-ink-muted">
                    {m.fromColumnName ? `${m.fromColumnName} -> ` : ""}{m.toColumnName} - {formatDateTime(m.createdAt, locale)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="bg-surface border border-line rounded-panel p-4">
          <h2 className="text-md font-semibold mb-3">{t("profileLatestComments", locale)}</h2>
          {latestComments.length === 0 ? (
            <p className="text-sm text-ink-muted">{t("none", locale)}</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {latestComments.map((c) => (
                <li key={c.id}>
                  <Link
                    href={`/tasks/${c.card.column.boardId}/cards/${c.card.id}`}
                    className="hover:underline truncate block"
                  >
                    {c.card.title}
                  </Link>
                  <div className="text-xs text-ink-muted line-clamp-2">{c.body}</div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {showSessions && (
        <div className="grid sm:grid-cols-2 gap-4">
          <SessionsList
            title={t("profileActiveSessions", locale)}
            sessions={activeSessions.map((s) => ({
              id: s.id,
              deviceType: s.deviceType as DeviceType,
              userAgent: s.userAgent,
              lastSeenAt: s.lastSeenAt.toISOString(),
            }))}
            locale={locale}
          />
          <SessionsList
            title={t("profileRecentSessions", locale)}
            sessions={recentSessions.map((s) => ({
              id: s.id,
              deviceType: s.deviceType as DeviceType,
              userAgent: s.userAgent,
              lastSeenAt: s.lastSeenAt.toISOString(),
            }))}
            locale={locale}
          />
        </div>
      )}
    </div>
  );
}

function Counter({ label, value }: { label: string; value: number }) {
  return (
    <div className="bg-surface border border-line rounded-panel p-4">
      <div className="text-sm text-ink-muted">{label}</div>
      <div className="text-xl font-semibold mt-1 tabular-nums">{value}</div>
    </div>
  );
}

function SessionsList({
  title,
  sessions,
  locale,
}: {
  title: string;
  sessions: { id: string; deviceType: DeviceType; userAgent: string | null; lastSeenAt: string }[];
  locale: import("@/lib/i18n").Locale;
}) {
  return (
    <section className="bg-surface border border-line rounded-panel p-4">
      <h2 className="text-md font-semibold mb-3">{title}</h2>
      {sessions.length === 0 ? (
        <p className="text-sm text-ink-muted">{t("none", locale)}</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {sessions.map((s) => (
            <li key={s.id} className="flex items-center gap-2">
              <DeviceIcon type={s.deviceType} />
              <span className="capitalize text-xs">
                {s.deviceType === "mobile"
                  ? t("profileSessionMobile", locale)
                  : s.deviceType === "desktop"
                  ? t("profileSessionDesktop", locale)
                  : t("profileSessionWeb", locale)}
              </span>
              <span className="text-xs text-ink-muted ml-auto tabular-nums">{formatDateTime(new Date(s.lastSeenAt), locale)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
