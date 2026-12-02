"use client";

import { useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { CalendarPlus, X } from "lucide-react";
import CalendarFeedPanel, { type CalendarFeedState } from "@/components/CalendarFeedPanel";
import { iconButtonClass } from "@/components/ui/button";
import { t, type Locale } from "@/lib/i18n";

// "Calendar feed" in the board header: anyone who can open the board can
// subscribe to its deadlines from a calendar app (src/server/calendar-feeds.ts).
export default function BoardCalendarFeed({
  boardId,
  boardName,
  feed,
  locale,
}: {
  boardId: string;
  boardName: string;
  feed: CalendarFeedState | null;
  locale: Locale;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="inline-flex items-center gap-1.5 rounded-control px-3 py-1 hover:bg-ink/5"
      >
        <CalendarPlus size={16} aria-hidden />
        {/* Icon only on a phone, where the header row is full. */}
        <span className="sr-only sm:not-sr-only">{t("calendarFeedTitle", locale)}</span>
      </button>
      <ModalOverlay
        isOpen={open}
        onOpenChange={setOpen}
        isDismissable
        className="fixed inset-0 z-[100] bg-black/40 flex items-center justify-center p-4"
      >
        <Modal className="w-full max-w-lg rounded-panel bg-raised text-ink shadow-float border border-line">
          <Dialog className="p-5 outline-none space-y-3">
            <div className="flex items-start justify-between gap-3">
              <Heading slot="title" className="text-lg font-semibold break-words min-w-0">
                {t("calendarFeedBoardTitle", locale).replace("{board}", boardName)}
              </Heading>
              <button
                type="button"
                className={iconButtonClass("-mr-2 -mt-1 shrink-0")}
                aria-label={t("close", locale)}
                onClick={() => setOpen(false)}
              >
                <X size={16} aria-hidden />
              </button>
            </div>
            <CalendarFeedPanel locale={locale} boardId={boardId} feed={feed} />
          </Dialog>
        </Modal>
      </ModalOverlay>
    </>
  );
}
