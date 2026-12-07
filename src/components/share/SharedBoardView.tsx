import Link from "next/link";
import { Check, Circle, Eye, Flag, Lock, Paperclip } from "lucide-react";
import CardFace from "@/components/board/CardFace";
import Logo from "@/components/Logo";
import TagChip from "@/components/ui/TagChip";
import { formatBytes } from "@/lib/attachments";
import { formatFieldValue } from "@/lib/custom-fields";
import { relativeDeadline } from "@/lib/deadline";
import { formatDate, intlLocale, t, type Locale } from "@/lib/i18n";
import { priorityBadgeClass, priorityLabel } from "@/lib/labels";
import { renderMarkdownToHtml } from "@/lib/markdown";
import { cn } from "@/lib/utils";
import type { SharedBoard, SharedCard } from "@/server/share-links";

// The read-only board behind a share link (src/app/share/[token]). No
// editing, dragging, menus or presence: the columns and the card faces as the
// board shows them (DESIGN.md 4.1: neutral card edges, priority and cover as
// pills in the tag row), and each card links to its read-only details.

// Same face as on the board (Column.tsx), without drag or edit affordances.
const faceClass =
  "relative block overflow-hidden rounded-card bg-raised border border-line shadow-card px-3 pt-2.5 pb-2.5 outline-none hover:border-line-strong focus-visible:ring-2 focus-visible:ring-accent";

export function SharedBoardView({ board, basePath, locale }: { board: SharedBoard; basePath: string; locale: Locale }) {
  return (
    <div className="min-h-screen flex flex-col">
      <header className="px-4 sm:px-6 pt-4 pb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold flex items-center gap-2 break-words">
            <span aria-hidden="true" className="w-3 h-3 rounded-full shrink-0" style={{ background: board.color }} />
            {board.name}
          </h1>
          {board.description && <p className="text-sm text-ink-muted max-w-prose">{board.description}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {board.archived && (
            <span className="px-2 py-0.5 rounded-control bg-ink/5 text-ink-muted">{t("boardArchived", locale)}</span>
          )}
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-control bg-ink/5 text-ink-muted">
            <Eye size={16} aria-hidden />
            {t("shareViewReadOnly", locale)}
          </span>
        </div>
      </header>
      <main className="flex-1 min-h-0">
        <div className="flex gap-3 overflow-x-auto px-4 sm:px-6 pb-4 snap-x snap-mandatory sm:snap-none items-start">
          {board.columns.map((column) => (
            <section
              key={column.id}
              aria-label={column.name}
              className="shrink-0 w-[85vw] sm:w-72 snap-start flex flex-col bg-surface border border-line rounded-panel"
            >
              <header className="px-3 py-2 flex items-center gap-2 border-b border-line">
                <h2 className="flex-1 min-w-0 font-semibold truncate">{column.name}</h2>
                <span className="text-sm tabular-nums text-ink-muted">
                  {column.wipLimit ? `${column.cards.length}/${column.wipLimit}` : column.cards.length}
                </span>
              </header>
              <ul className="px-2 py-2 space-y-2 min-h-12">
                {column.cards.map((card) => (
                  <li key={card.id} data-card-id={card.id}>
                    <Link href={`${basePath}?card=${encodeURIComponent(card.id)}`} scroll={false} prefetch={false} className={faceClass}>
                      <CardFace card={card} locale={locale} fields={board.fields} />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </main>
      <footer className="px-4 sm:px-6 py-4 flex items-center gap-2 text-sm text-ink-muted">
        <Logo size={20} />
        <span>{t("shareViewFooter", locale)}</span>
      </footer>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <dt className="text-sm font-medium text-ink-muted">{label}</dt>
      <dd className="text-base">{children}</dd>
    </div>
  );
}

/**
 * The read-only details of one card, inside SharedCardDialog and, for board
 * observers, in the card panel. `attachmentHref` (signed-in observers only)
 * turns attachment names into downloads; share links never get it.
 */
export function SharedCardBody({
  card,
  locale,
  attachmentHref,
}: {
  card: SharedCard;
  locale: Locale;
  attachmentHref?: (id: string) => string;
}) {
  const deadline = card.deadline ? relativeDeadline(card.deadline, locale) : null;
  const badge = priorityBadgeClass(card.priority);
  const done = card.checklist.filter((i) => i.done).length;
  const nf = intlLocale(locale);
  return (
    <>
      <dl className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <Field label={t("shareViewColumn", locale)}>{card.columnName}</Field>
        <Field label={t("cardPriority", locale)}>
          {badge ? (
            <span className={cn("inline-flex items-center gap-1 rounded-control px-1.5 py-px text-sm font-medium", badge)}>
              <Flag size={12} aria-hidden />
              {priorityLabel(card.priority, locale)}
            </span>
          ) : (
            priorityLabel(card.priority, locale)
          )}
        </Field>
        <Field label={t("cardDeadline", locale)}>
          {deadline ? (
            <span
              className={cn(
                deadline.tone === "late" && "text-danger font-medium",
                deadline.tone === "soon" && "text-warning font-medium"
              )}
            >
              {deadline.tone === "late" && <span className="sr-only">{t("cardOverdue", locale)}: </span>}
              {formatDate(new Date(card.deadline!), locale)} ({deadline.label})
            </span>
          ) : (
            <span className="text-ink-muted">{t("none", locale)}</span>
          )}
        </Field>
        <Field label={t("cardAssignees", locale)}>
          {card.assignees.length ? card.assignees.join(", ") : <span className="text-ink-muted">{t("none", locale)}</span>}
        </Field>
        <div className="col-span-2 space-y-1">
          <dt className="text-sm font-medium text-ink-muted">{t("cardTags", locale)}</dt>
          <dd className="flex flex-wrap items-center gap-1">
            {card.coverColor && (
              <span
                aria-hidden
                data-cover
                className="inline-block h-2 w-6 rounded-full ring-1 ring-inset ring-ink/15"
                style={{ background: card.coverColor }}
              />
            )}
            {card.tags.length ? (
              card.tags.map((tag) => <TagChip key={tag.id} name={tag.name} color={tag.color} />)
            ) : (
              <span className="text-ink-muted">{t("none", locale)}</span>
            )}
          </dd>
        </div>
        {card.fields?.map(({ field, value }) => {
          const text = formatFieldValue(field, value, locale);
          return text ? (
            <Field key={field.id} label={field.name}>
              <span className="break-words">{text}</span>
            </Field>
          ) : null;
        })}
      </dl>

      {card.blockedBy.length > 0 && (
        <section className="space-y-1">
          <h3 className="text-md font-semibold flex items-center gap-1.5">
            <Lock size={16} aria-hidden className="text-danger" />
            {t("cardBlockedBy", locale)}
          </h3>
          <ul className="list-disc pl-5">
            {card.blockedBy.map((title, i) => (
              <li key={i}>{title}</li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3 className="text-md font-semibold mb-2">{t("cardDescription", locale)}</h3>
        {card.description ? (
          <div
            className="text-md max-w-[70ch] break-words [&_a]:text-accent [&_a]:underline [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-5 [&_ol]:pl-5 [&_h3]:font-semibold [&_h4]:font-semibold [&_h5]:font-semibold space-y-2"
            dangerouslySetInnerHTML={{ __html: renderMarkdownToHtml(card.description) }}
          />
        ) : (
          <p className="text-ink-muted">{t("none", locale)}</p>
        )}
      </section>

      <section>
        <h3 className="text-md font-semibold mb-2">
          {t("cardSubtasks", locale)}
          {card.checklist.length > 0 && (
            <span className="ml-2 text-sm font-normal text-ink-muted tabular-nums">
              {done}/{card.checklist.length}
            </span>
          )}
        </h3>
        {card.checklist.length === 0 ? (
          <p className="text-ink-muted">{t("cardNoSubtasks", locale)}</p>
        ) : (
          <ul className="space-y-1">
            {card.checklist.map((item) => (
              <li key={item.id} className="flex items-start gap-2 min-h-7">
                {item.done ? (
                  <Check size={16} aria-hidden className="mt-0.5 text-success shrink-0" />
                ) : (
                  <Circle size={16} aria-hidden className="mt-0.5 text-ink-muted shrink-0" />
                )}
                <span className="sr-only">{t(item.done ? "shareViewItemDone" : "shareViewItemOpen", locale)}: </span>
                <span className={cn("flex-1 min-w-0 break-words", item.done && "line-through text-ink-muted")}>{item.title}</span>
                {item.dueDate && (
                  <span className="text-xs text-ink-muted tabular-nums">
                    {formatDate(new Date(`${item.dueDate}T00:00:00`), locale)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className="text-md font-semibold mb-2">{t("cardAttachments", locale)}</h3>
        {card.attachments.length === 0 ? (
          <p className="text-ink-muted">{t("attachmentsEmpty", locale)}</p>
        ) : (
          <>
            <ul aria-label={t("attachmentFiles", locale)} className="space-y-2">
              {card.attachments.map((a) => (
                <li key={a.id} className="flex items-center gap-3 rounded-card border border-line bg-surface p-2">
                  <Paperclip size={16} aria-hidden className="text-ink-muted shrink-0" />
                  <span className="flex-1 min-w-0">
                    {attachmentHref ? (
                      <a href={attachmentHref(a.id)} className="block truncate text-accent hover:underline" download>
                        {a.fileName}
                      </a>
                    ) : (
                      <span className="block truncate">{a.fileName}</span>
                    )}
                    <span className="block text-xs text-ink-muted">{formatBytes(a.size, nf)}</span>
                  </span>
                </li>
              ))}
            </ul>
            {!attachmentHref && <p className="mt-2 text-sm text-ink-muted">{t("shareViewAttachmentsHint", locale)}</p>}
          </>
        )}
      </section>
    </>
  );
}
