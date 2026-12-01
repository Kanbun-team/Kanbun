"use client";

import { Clock, Flag, Hourglass, Lock, ListChecks, MessageSquare, Paperclip } from "lucide-react";
import Avatar from "@/components/Avatar";
import TagChip from "@/components/ui/TagChip";
import { cn } from "@/lib/utils";
import { formatDate, t, tn, type Locale } from "@/lib/i18n";
import { priorityBadgeClass, priorityLabel } from "@/lib/labels";
import { relativeDeadline } from "@/lib/deadline";
import type { CardDTO } from "./types";

// The card face (DESIGN.md 4.1). Quiet by default: no colored edges; priority
// shows only for High and Critical (a pill beside the tags), the cover color
// is a small swatch pill, and deadlines are relative and turn amber when due
// within a day and vermilion when late.
export default function CardFace({ card, locale }: { card: CardDTO; locale: Locale }) {
  const deadline = card.deadline ? relativeDeadline(card.deadline, locale) : null;
  const priority = priorityBadgeClass(card.priority);
  const extra = card.assignees.length - 3;
  const stale = card.staleDays !== undefined ? tn("cardStaleA11y", card.staleDays, locale) : null;

  return (
    <>
      <span className="block text-base font-medium leading-snug line-clamp-3 break-words pr-6">{card.title}</span>
      {(priority || card.coverColor || card.tags.length > 0) && (
        <span className="flex flex-wrap items-center gap-1 mt-2">
          {card.coverColor && (
            // Decoration the owner picked, like the old top band: no meaning to
            // announce. The ring keeps light colors visible on the card surface.
            <span
              aria-hidden
              data-cover
              className="inline-block h-2 w-6 rounded-full ring-1 ring-inset ring-ink/15"
              style={{ background: card.coverColor }}
            />
          )}
          {priority && (
            <span
              data-priority={card.priority}
              className={cn("inline-flex items-center gap-1 rounded-control px-1.5 py-px text-xs font-medium", priority)}
            >
              <Flag size={12} aria-hidden />
              <span aria-hidden>{priorityLabel(card.priority, locale)}</span>
              <span className="sr-only">, {t("cardPriorityA11y", locale).replace("{priority}", priorityLabel(card.priority, locale))}</span>
            </span>
          )}
          {card.tags.map((tag) => (
            <TagChip key={tag.id} name={tag.name} color={tag.color} />
          ))}
        </span>
      )}
      {(deadline || stale || card.subtasksTotal > 0 || card.commentsCount > 0 || card.attachmentsCount > 0 || card.blockedByCount > 0 || card.assignees.length > 0) && (
        <span className="mt-2 flex items-center justify-between gap-2 text-sm text-ink-muted">
          <span className="flex items-center gap-x-3 gap-y-1 flex-wrap tabular-nums">
            {deadline && (
              <span
                title={formatDate(new Date(card.deadline!), locale)}
                className={cn(
                  "inline-flex items-center gap-1",
                  deadline.tone === "late" && "text-danger font-medium",
                  deadline.tone === "soon" && "text-warning font-medium"
                )}
              >
                <Clock size={14} aria-hidden />
                {deadline.tone === "late" && <span className="sr-only">{t("cardOverdue", locale)}: </span>}
                {deadline.label}
              </span>
            )}
            {stale && (
              // Quiet on purpose (no status color): a hint to look, not an alarm.
              <span title={stale} className="inline-flex items-center gap-1" data-stale>
                <Hourglass size={14} aria-hidden />
                <span aria-hidden>{card.staleDays}</span>
                <span className="sr-only">{stale}</span>
              </span>
            )}
            {card.subtasksTotal > 0 && (
              <span className={cn("inline-flex items-center gap-1", card.subtasksDone === card.subtasksTotal && "text-success")}>
                <ListChecks size={14} aria-hidden />
                <span aria-hidden>
                  {card.subtasksDone}/{card.subtasksTotal}
                </span>
                <span className="sr-only">
                  {tn("cardSubtasksA11y", card.subtasksTotal, locale).replace("{done}", String(card.subtasksDone))}
                </span>
              </span>
            )}
            {card.commentsCount > 0 && (
              <span className="inline-flex items-center gap-1">
                <MessageSquare size={14} aria-hidden />
                <span aria-hidden>{card.commentsCount}</span>
                <span className="sr-only">{tn("cardCommentsA11y", card.commentsCount, locale)}</span>
              </span>
            )}
            {card.attachmentsCount > 0 && (
              <span className="inline-flex items-center gap-1">
                <Paperclip size={14} aria-hidden />
                <span aria-hidden>{card.attachmentsCount}</span>
                <span className="sr-only">{tn("cardAttachmentsA11y", card.attachmentsCount, locale)}</span>
              </span>
            )}
            {card.blockedByCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-control px-1.5 py-px text-xs font-medium bg-danger/10 text-danger">
                <Lock size={12} aria-hidden />
                {t("cardBlocked", locale)}
              </span>
            )}
          </span>
          {card.assignees.length > 0 && (
            <span className="flex -space-x-1.5 shrink-0">
              {card.assignees.slice(0, 3).map((u) => (
                <Avatar
                  key={u.id}
                  src={u.avatarUrl}
                  name={u.displayName ?? u.username}
                  size={22}
                  className="rounded-full ring-2 ring-raised"
                />
              ))}
              {extra > 0 && (
                <span className="relative w-[22px] h-[22px] rounded-full ring-2 ring-raised bg-line text-ink text-xs font-semibold flex items-center justify-center">
                  +{extra}
                </span>
              )}
            </span>
          )}
        </span>
      )}
    </>
  );
}
