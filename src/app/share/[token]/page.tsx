import { cache } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getLocale } from "@/lib/get-locale";
import { t } from "@/lib/i18n";
import { clientIp } from "@/lib/rate-limit";
import { SHARE_PATH } from "@/lib/share-links";
import ShareAutoRefresh from "@/components/share/ShareAutoRefresh";
import SharedCardDialog from "@/components/share/SharedCardDialog";
import { SharedBoardView, SharedCardBody } from "@/components/share/SharedBoardView";
import { loadSharedBoard, loadSharedCard, openShareLink } from "@/server/share-links";

// A board's read-only share link: /share/ksh_<64 hex>. No session: the token
// in the path is the only credential and reads only this board
// (src/server/share-links.ts). src/proxy.ts lets the path through without a
// sign-in redirect; next.config.mjs adds X-Robots-Tag and no-referrer.

export const dynamic = "force-dynamic";

const ROBOTS = { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } } as const;

// The metadata and the page share one lookup (and count one miss) per request.
const open = cache(async (token: string) => openShareLink(token, clientIp(await headers())));

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  const opened = await open(token);
  if (!opened) return { robots: ROBOTS, referrer: "no-referrer" };
  const board = await sharedBoard(opened.boardId);
  return { title: board?.name, robots: ROBOTS, referrer: "no-referrer" };
}

const sharedBoard = cache(async (boardId: string) => loadSharedBoard(boardId, t("shareViewMember", await getLocale())));

export default async function SharePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ card?: string | string[] }>;
}) {
  const [{ token }, query, locale] = await Promise.all([params, searchParams, getLocale()]);
  const opened = await open(token);
  if (!opened) notFound();
  const board = await sharedBoard(opened.boardId);
  if (!board) notFound();

  const basePath = `${SHARE_PATH}${token}`;
  const cardId = typeof query.card === "string" ? query.card : null;
  const card = cardId ? await loadSharedCard(opened.boardId, cardId, t("shareViewMember", locale)) : null;

  return (
    <>
      <SharedBoardView board={board} basePath={basePath} locale={locale} />
      {card && (
        <SharedCardDialog key={card.id} title={card.title} closeHref={basePath} closeLabel={t("close", locale)}>
          <SharedCardBody card={card} locale={locale} />
        </SharedCardDialog>
      )}
      <ShareAutoRefresh />
    </>
  );
}
