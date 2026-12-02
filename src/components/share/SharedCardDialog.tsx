"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { X } from "lucide-react";
import { iconButtonClass } from "@/components/ui/button";

// The read-only card on a shared board (?card=<id>). The content is rendered
// on the server; closing goes back to the board's share URL.
export default function SharedCardDialog({
  title,
  closeHref,
  closeLabel,
  children,
}: {
  title: string;
  closeHref: string;
  closeLabel: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const close = () => router.push(closeHref, { scroll: false });
  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => {
        if (!open) close();
      }}
      isDismissable
      className="fixed inset-0 z-[100] bg-black/40 flex items-start sm:items-center justify-center p-0 sm:p-4 overflow-y-auto"
    >
      <Modal className="w-full sm:max-w-2xl min-h-full sm:min-h-0 sm:rounded-panel bg-raised text-ink shadow-float border border-line">
        <Dialog className="p-5 outline-none space-y-5" data-testid="shared-card">
          <div className="flex items-start justify-between gap-3">
            <Heading slot="title" className="text-lg font-semibold break-words min-w-0">
              {title}
            </Heading>
            <button type="button" className={iconButtonClass("-mr-2 -mt-1 shrink-0")} aria-label={closeLabel} onClick={close}>
              <X size={16} aria-hidden />
            </button>
          </div>
          {children}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
