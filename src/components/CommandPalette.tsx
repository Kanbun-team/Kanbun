"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  Autocomplete,
  Dialog,
  Header,
  Input,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  Modal,
  ModalOverlay,
  TextField,
} from "react-aria-components";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  CalendarX,
  Check,
  Copy,
  Eye,
  EyeOff,
  FileText,
  Flag,
  Keyboard,
  Link2,
  Tag,
  LayoutGrid,
  ListTodo,
  MoveRight,
  Plus,
  Search,
  Settings,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  BarChart3,
} from "lucide-react";
import Avatar from "@/components/Avatar";
import { intlLocale, t, type DictKey, type Locale } from "@/lib/i18n";
import { useUi } from "@/components/ui/UiProvider";
import { ShortcutsDialog } from "@/components/board/dialogs";
import { cn } from "@/lib/utils";
import { buildFtsQuery, parseSnippet, searchTerms, squashWhitespace } from "@/lib/search-query";
import { searchAction, type SearchResults } from "@/server/search-actions";
import { paletteBoardAction, paletteCardAction, type PaletteBoard, type PaletteCard, type PaletteColumn } from "@/server/palette-actions";
import {
  addCardAction,
  deleteCardAction,
  moveCardAction,
  toggleAssigneeAction,
  toggleCardTagAction,
  updateCardAction,
} from "@/server/tasks-actions";
import { toggleCardWatchAction } from "@/server/watch-actions";
import { duplicateCardAction } from "@/server/copy-actions";
import { archiveCardAction, restoreArchivedCardAction } from "@/server/archive-actions";
import { PRIORITIES, priorityLabel } from "@/lib/labels";
import { deadlineKey } from "@/lib/board-views";
import { cardUrl, deadlineField, deadlineLabel, matchesOption, onFirst, personName } from "@/lib/command-palette";
import { DatePickerPanel } from "@/components/ui/DatePicker";
import { sendOrWarn } from "@/components/ui/offline";
import { useArchiveUndo, useUndo } from "@/components/ui/useUndo";
import { markLocalCards } from "@/components/board/live-changes";
import type { ActionResult } from "@/lib/action-result";
import type { RuleRunNotice } from "@/lib/automations";
import { useRuleUndo } from "@/components/ui/useRuleUndo";

// Global search and command palette (Cmd/Ctrl+K). Boards and cards come from
// the server (FTS5, see src/server/search-actions.ts); actions are filtered
// here. React Aria's Autocomplete keeps focus in the input and moves a virtual
// focus (aria-activedescendant) through the list.
//
// Card actions (open, move to a column, assign to me, priority, deadline,
// tags, assignees, watch, copy link, archive, move to trash; restore for an
// archived card): for the card on screen
// they are listed under its title; for a card in the results, the right
// arrow switches the palette to that card's actions (Escape or Backspace
// goes back). Deadline, tags and assignees open a sub-view (the shared date
// picker, or a filterable list of the board's tags or people); Escape,
// Backspace or the back button return to where it was opened from. On a
// board, "New card on <board>" asks for a title and adds the card to the
// first column.

const OPEN_EVENT = "kanbun:open-command-palette";
const DEBOUNCE_MS = 150;

/** Opens the palette from anywhere (the nav button uses this). */
export function openCommandPalette() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

function subscribeNothing() {
  return () => {};
}

function isApplePlatform(): boolean {
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
}

/** "⌘K" on Apple devices, "Ctrl K" elsewhere. Server render assumes Ctrl. */
function useShortcutLabel(locale: Locale): string {
  const apple = useSyncExternalStore(subscribeNothing, isApplePlatform, () => false);
  return apple ? "⌘K" : `${t("kbdCtrl", locale)} K`;
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex items-center min-w-6 justify-center text-xs font-sans font-medium text-ink-muted border border-line-strong border-b-2 rounded-control px-1.5 bg-surface",
        className
      )}
    >
      {children}
    </kbd>
  );
}

/** "Search" in the top nav: a labelled button with the shortcut on wide
 * screens, an icon button (same accessible name, from its hidden text) on
 * phones. */
export function SearchButton({ locale }: { locale: Locale }) {
  const shortcut = useShortcutLabel(locale);
  return (
    <button
      type="button"
      onClick={openCommandPalette}
      aria-keyshortcuts="Control+K Meta+K"
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-control font-medium text-base text-ink-muted hover:text-ink transition-colors duration-[120ms]",
        "w-11 h-11 hover:bg-ink/5",
        "sm:w-auto sm:h-8 sm:pl-2 sm:pr-1.5 sm:border sm:border-line-strong sm:bg-surface sm:hover:bg-paper"
      )}
    >
      <Search size={16} aria-hidden className="max-sm:w-5 max-sm:h-5" />
      <span className="sr-only sm:not-sr-only">{t("search", locale)}</span>
      <Kbd className="hidden sm:inline-flex ml-2">
        <span aria-hidden>{shortcut}</span>
      </Kbd>
    </button>
  );
}

export default function CommandPalette() {
  const { locale } = useUi();
  const [open, setOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen((o) => !o);
    }
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener(OPEN_EVENT, onOpen);
    };
  }, []);

  // React Aria gives focus back to the element focused before the palette
  // opened. When a palette action re-rendered the page, that element can be
  // gone: focus then goes to the open card panel (so Escape still closes it)
  // instead of being lost on the page body.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const timer = setTimeout(() => {
      const active = document.activeElement;
      if (active && active !== document.body && document.contains(active)) return;
      const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]');
      dialogs[dialogs.length - 1]?.focus();
    }, 50);
    return () => clearTimeout(timer);
  }, [open]);

  return (
    <>
      <ModalOverlay
        isOpen={open}
        onOpenChange={setOpen}
        isDismissable
        className="fixed inset-0 z-[110] bg-black/40 flex items-start justify-center p-4 pt-[min(12vh,6rem)]"
      >
        <Modal className="w-full max-w-xl rounded-panel bg-raised text-ink shadow-float border border-line overflow-hidden">
          <Dialog aria-label={t("paletteLabel", locale)} className="outline-none">
            <PaletteBody
              locale={locale}
              onClose={() => setOpen(false)}
              onShortcuts={() => {
                setOpen(false);
                setShortcutsOpen(true);
              }}
            />
          </Dialog>
        </Modal>
      </ModalOverlay>
      <ShortcutsDialog open={shortcutsOpen} locale={locale} onClose={() => setShortcutsOpen(false)} />
    </>
  );
}

interface PaletteItem {
  id: string;
  label: string;
  icon: ReactNode;
  run: () => void;
  /** Also matched by the filter (a person's username). */
  keywords?: string;
  /** Shown after the label (a check for a tag on the card). */
  trailing?: ReactNode;
}

/** Sub-views of a card's actions. `from` is where Back returns to. */
type CardView = "deadline" | "tags" | "people";

type Mode =
  | { kind: "search" }
  | { kind: "card"; card: PaletteCard }
  | { kind: "loading"; title: string }
  | { kind: "newCard"; board: PaletteBoard; column: PaletteColumn }
  | { kind: CardView; card: PaletteCard; from: "search" | "card" };

/** The board or card the page behind the palette shows, from the URL. */
function pageContext(pathname: string): { boardId: string; cardId: string | null } | null {
  const m = /^\/tasks\/([^/]+)(?:\/cards\/([^/]+))?\/?$/.exec(pathname);
  if (!m || m[1] === "me" || m[1] === "import") return null;
  return { boardId: m[1], cardId: m[2] ?? null };
}

const fd = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return form;
};

function PaletteBody({ locale, onClose, onShortcuts }: { locale: Locale; onClose: () => void; onShortcuts: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const ui = useUi();
  const offerRuleUndo = useRuleUndo();
  const offerUndo = useUndo();
  const offerArchiveUndo = useArchiveUndo();
  const { report } = ui;
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ query: string; data: SearchResults } | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: "search" });
  const [context, setContext] = useState<{ board: PaletteBoard | null; card: PaletteCard | null }>({ board: null, card: null });
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const tr = (key: DictKey, vars: Record<string, string> = {}) =>
    Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, v), t(key, locale));

  const trimmed = query.trim();
  const searching = mode.kind === "search";
  const hasTerms = searching && buildFtsQuery(trimmed) !== null;

  // The board or card on screen: its actions are offered without searching.
  const page = pageContext(pathname);
  const pageBoardId = page?.boardId ?? null;
  const pageCardId = page?.cardId ?? null;
  useEffect(() => {
    if (!pageBoardId) return;
    let cancelled = false;
    (async () => {
      if (pageCardId) {
        const res = await paletteCardAction(pageCardId);
        if (!cancelled && res.ok) setContext({ board: res.data.board, card: res.data });
      } else {
        const res = await paletteBoardAction(pageBoardId);
        if (!cancelled && res.ok) setContext({ board: res.data, card: null });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pageBoardId, pageCardId]);

  useEffect(() => {
    if (!hasTerms) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const res = await searchAction(trimmed);
      if (cancelled) return;
      if (res.ok) setResults({ query: trimmed, data: res.data });
      else report(res);
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trimmed, hasTerms, report]);

  const go = useCallback(
    (href: string) => {
      onClose();
      router.push(href);
    },
    [onClose, router]
  );

  /** Runs a card change, then closes with a confirmation. */
  async function change(run: () => Promise<ActionResult<unknown>>, message: string) {
    if (busy) return;
    setBusy(true);
    const raw = await sendOrWarn(ui, run);
    setBusy(false);
    if (!raw) return;
    const result = ui.report(raw);
    if (!result.ok) return;
    onClose();
    // A move can set off automation rules: their toast offers Undo.
    const notices = (result.data as { automation?: RuleRunNotice[] } | undefined)?.automation;
    if (!offerRuleUndo(notices)) ui.toast({ message });
    router.refresh();
  }

  function back() {
    if (isCardView(mode) && mode.from === "card") setMode({ kind: "card", card: mode.card });
    else setMode({ kind: "search" });
    setQuery("");
  }

  function openView(view: CardView, card: PaletteCard) {
    setMode({ kind: view, card, from: mode.kind === "card" ? "card" : "search" });
    setQuery("");
  }

  /** Moves the card to the trash, with Undo in the toast (like the card menu). */
  async function trash(card: PaletteCard) {
    if (busy) return;
    setBusy(true);
    const raw = await sendOrWarn(ui, () => deleteCardAction(fd({ cardId: card.id })));
    setBusy(false);
    if (!raw) return;
    const result = ui.report(raw);
    if (!result.ok) return;
    onClose();
    // The card on screen is gone: show its board instead.
    if (card.id === pageCardId) router.push(`/tasks/${card.boardId}`);
    offerUndo(t("cardDeleted", locale), result.data.trashId);
    router.refresh();
  }

  /** Archives the card, with Undo in the toast (like moving it to the trash). */
  async function archive(card: PaletteCard) {
    if (busy) return;
    setBusy(true);
    const raw = await sendOrWarn(ui, () => archiveCardAction(fd({ cardId: card.id })));
    setBusy(false);
    if (!raw) return;
    const result = ui.report(raw);
    if (!result.ok) return;
    onClose();
    // The card on screen left the board: show the board instead.
    if (card.id === pageCardId) router.push(`/tasks/${card.boardId}`);
    offerArchiveUndo(tr("cardArchivedToast", { title: card.title }), card.id);
    router.refresh();
  }

  async function copyLink(card: PaletteCard) {
    const url = cardUrl(window.location.origin, card.boardId, card.id);
    let copied = true;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // No clipboard (a plain-http address that is not localhost, or blocked).
      copied = false;
    }
    onClose();
    if (copied) ui.toast({ message: tr("paletteCardLinkCopied", { title: card.title }) });
    else ui.toast({ message: tr("paletteCardLinkCopyFailed", { url }), tone: "error" });
  }

  async function openCardMode(cardId: string, title: string) {
    setMode({ kind: "loading", title });
    setQuery("");
    const res = await paletteCardAction(cardId);
    if (!res.ok) {
      report(res);
      setMode({ kind: "search" });
      return;
    }
    setMode({ kind: "card", card: res.data });
  }

  function cardItems(card: PaletteCard): PaletteItem[] {
    const items: PaletteItem[] = [];
    if (card.id !== pageCardId) {
      items.push({
        id: "open",
        label: t("paletteCardOpen", locale),
        icon: <FileText size={16} aria-hidden />,
        run: () => go(`/tasks/${card.boardId}/cards/${card.id}`),
      });
    }
    const watchItem: PaletteItem = {
      id: "watch",
      label: t(card.watching ? "paletteCardUnwatch" : "paletteCardWatch", locale),
      icon: card.watching ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />,
      run: () => change(() => toggleCardWatchAction(card.id), t(card.watching ? "watchCardOff" : "watchCardOn", locale)),
    };
    const copyItem: PaletteItem = {
      id: "copy-link",
      label: t("paletteCardCopyLink", locale),
      icon: <Link2 size={16} aria-hidden />,
      run: () => void copyLink(card),
    };
    const trashItem: PaletteItem = {
      id: "trash",
      label: t("paletteCardTrash", locale),
      icon: <Trash2 size={16} aria-hidden />,
      run: () => void trash(card),
    };
    if (!card.board.canEdit) {
      // Observers: open, watch and copy the link; nothing that changes the card.
      items.push(watchItem, copyItem);
      return items;
    }
    if (card.archived) {
      // Off the board: bring it back first; moves and edits come after.
      const column = card.board.columns.find((c) => c.id === card.columnId)?.name ?? "";
      items.push(
        {
          id: "restore",
          label: t("paletteCardRestore", locale),
          icon: <ArchiveRestore size={16} aria-hidden />,
          run: () =>
            change(
              () => restoreArchivedCardAction(fd({ cardId: card.id })),
              tr("cardRestoredToast", { title: card.title, column })
            ),
        },
        watchItem,
        copyItem,
        trashItem
      );
      return items;
    }
    for (const col of card.board.columns) {
      if (col.id === card.columnId) continue;
      items.push({
        id: `move:${col.id}`,
        label: tr("paletteCardMove", { column: col.name }),
        icon: <MoveRight size={16} aria-hidden />,
        run: () =>
          change(
            () => moveCardAction({ cardId: card.id, toColumnId: col.id, position: END_OF_COLUMN }),
            tr("paletteCardMoved", { title: card.title, column: col.name })
          ),
      });
    }
    if (card.canAssignMe) {
      const on = !card.assignedToMe;
      items.push({
        id: "assign",
        label: t(on ? "paletteCardAssignMe" : "paletteCardUnassignMe", locale),
        icon: on ? <UserPlus size={16} aria-hidden /> : <UserMinus size={16} aria-hidden />,
        run: () =>
          change(
            () => toggleAssigneeAction(fd({ cardId: card.id, userId: card.meId, on: on ? "1" : "0" })),
            tr(on ? "paletteCardAssigned" : "paletteCardUnassigned", { title: card.title })
          ),
      });
    }
    if (card.people.length > 0) {
      items.push({
        id: "people",
        label: t("paletteCardPeople", locale),
        icon: <Users size={16} aria-hidden />,
        run: () => openView("people", card),
      });
    }
    items.push({
      id: "deadline",
      label: t(card.deadline ? "paletteCardDeadlineChange" : "paletteCardDeadline", locale),
      icon: <CalendarDays size={16} aria-hidden />,
      run: () => openView("deadline", card),
    });
    if (card.deadline) {
      items.push({
        id: "deadline-clear",
        label: t("paletteCardDeadlineClear", locale),
        icon: <CalendarX size={16} aria-hidden />,
        run: () =>
          change(
            () => updateCardAction(fd({ cardId: card.id, deadline: deadlineField(null) })),
            tr("paletteCardDeadlineCleared", { title: card.title })
          ),
      });
    }
    if (card.tags.length > 0) {
      items.push({
        id: "tags",
        label: t("paletteCardTags", locale),
        icon: <Tag size={16} aria-hidden />,
        run: () => openView("tags", card),
      });
    }
    for (const p of PRIORITIES) {
      if (p === card.priority) continue;
      const label = priorityLabel(p, locale);
      items.push({
        id: `priority:${p}`,
        label: tr("paletteCardPriority", { priority: label }),
        icon: <Flag size={16} aria-hidden />,
        run: () =>
          change(
            () => updateCardAction(fd({ cardId: card.id, priority: p })),
            tr("paletteCardPrioritySet", { title: card.title, priority: label })
          ),
      });
    }
    items.push(
      watchItem,
      copyItem,
      {
        id: "duplicate",
        label: t("cardDuplicate", locale),
        icon: <Copy size={16} aria-hidden />,
        run: () =>
          change(async () => {
            const result = await duplicateCardAction(fd({ cardId: card.id }));
            if (result.ok) markLocalCards([result.data.cardId]);
            return result;
          }, tr("cardDuplicatedToast", { title: card.title })),
      },
      {
        id: "archive",
        label: t("cardArchive", locale),
        icon: <Archive size={16} aria-hidden />,
        run: () => void archive(card),
      },
      trashItem
    );
    return items;
  }

  /** "Add tag" or "Remove tag" for each of the board's tags, the card's own first. */
  function tagItems(card: PaletteCard): PaletteItem[] {
    return onFirst(card.tags).map((tag) => ({
      id: tag.id,
      label: tr(tag.on ? "paletteTagRemove" : "paletteTagAdd", { tag: tag.name }),
      icon: <span aria-hidden className="block w-3 h-3 rounded-full" style={{ backgroundColor: tag.color }} />,
      trailing: tag.on ? <Check size={16} aria-hidden className="text-accent" /> : undefined,
      run: () =>
        change(
          () => toggleCardTagAction(fd({ cardId: card.id, tagId: tag.id, on: tag.on ? "0" : "1" })),
          tr(tag.on ? "paletteTagRemoved" : "paletteTagAdded", { tag: tag.name, title: card.title })
        ),
    }));
  }

  /** "Assign" or "Unassign" for each person who can be assigned, the card's assignees first. */
  function peopleItems(card: PaletteCard): PaletteItem[] {
    return onFirst(card.people).map((person) => {
      const name = personName(person);
      return {
        id: person.id,
        label: tr(person.on ? "palettePersonUnassign" : "palettePersonAssign", { name }),
        keywords: person.username,
        icon: <Avatar src={person.avatarUrl} name={name} size={20} decorative />,
        trailing: person.on ? <Check size={16} aria-hidden className="text-accent" /> : undefined,
        run: () =>
          change(
            () => toggleAssigneeAction(fd({ cardId: card.id, userId: person.id, on: person.on ? "0" : "1" })),
            tr(person.on ? "palettePersonUnassigned" : "palettePersonAssigned", { name, title: card.title })
          ),
      };
    });
  }

  const actions: PaletteItem[] = useMemo(() => {
    const list: PaletteItem[] = [];
    const board = context.board;
    if (board && board.canEdit && board.columns.length > 0) {
      list.push({
        id: "new-card",
        label: t("paletteNewCard", locale).replace("{board}", board.name),
        icon: <Plus size={16} aria-hidden />,
        run: () => {
          setMode({ kind: "newCard", board, column: board.columns[0] });
          setQuery("");
        },
      });
    }
    if (board) {
      list.push({
        id: "insights",
        label: t("paletteBoardInsights", locale).replace("{board}", board.name),
        icon: <BarChart3 size={16} aria-hidden />,
        run: () => go(`/tasks/${board.id}/insights`),
      });
      list.push({
        id: "archive",
        label: t("paletteBoardArchive", locale).replace("{board}", board.name),
        icon: <Archive size={16} aria-hidden />,
        run: () => go(`/tasks/${board.id}/archive`),
      });
    }
    const fixed: [string, DictKey, ReactNode, () => void][] = [
      ["my-tasks", "paletteGoMyTasks", <ListTodo key="i" size={16} aria-hidden />, () => go("/tasks/me")],
      ["boards", "paletteGoBoards", <LayoutGrid key="i" size={16} aria-hidden />, () => go("/tasks")],
      ["trash", "paletteOpenTrash", <Trash2 key="i" size={16} aria-hidden />, () => go("/trash")],
      ["settings", "paletteOpenSettings", <Settings key="i" size={16} aria-hidden />, () => go("/settings")],
      ["shortcuts", "paletteShortcuts", <Keyboard key="i" size={16} aria-hidden />, onShortcuts],
    ];
    for (const [id, label, icon, run] of fixed) list.push({ id, label: t(label, locale), icon, run });
    return list;
  }, [context.board, go, locale, onShortcuts]);

  // While a search is on its way the list stays empty, so React Aria moves the
  // virtual focus to the first result as soon as the results arrive.
  const pending = hasTerms && results?.query !== trimmed;
  const terms = searchTerms(trimmed);
  const data = hasTerms && !pending ? results?.data : undefined;
  const boards = searching ? data?.boards ?? [] : [];
  const cards = searching ? data?.cards ?? [] : [];
  const filter = (items: PaletteItem[]) =>
    pending ? [] : items.filter((a) => matchesOption(a.label, a.keywords, terms));
  const shownActions = searching ? filter(actions) : [];
  const contextCard = searching ? context.card : null;
  const shownContext = contextCard ? filter(cardItems(contextCard)) : [];
  // The list of a card's actions, or of its tags or people.
  const scopedItems =
    mode.kind === "card"
      ? cardItems(mode.card)
      : mode.kind === "tags"
        ? tagItems(mode.card)
        : mode.kind === "people"
          ? peopleItems(mode.card)
          : [];
  const shownCardItems = filter(scopedItems);

  const runKey = (key: string) => {
    const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    if (kind === "action") actions.find((a) => a.id === id)?.run();
    else if (kind === "context" && contextCard) cardItems(contextCard).find((a) => a.id === id)?.run();
    else if (kind === "cardAction") scopedItems.find((a) => a.id === id)?.run();
    else if (kind === "board") go(`/tasks/${id}`);
    else if (kind === "card") {
      const card = cards.find((c) => c.id === id);
      if (card) go(`/tasks/${card.boardId}/cards/${card.id}`);
    }
  };

  const firstKey = boards[0]
    ? `board:${boards[0].id}`
    : cards[0]
      ? `card:${cards[0].id}`
      : shownContext[0]
        ? `context:${shownContext[0].id}`
        : shownCardItems[0]
          ? `cardAction:${shownCardItems[0].id}`
          : shownActions[0]
            ? `action:${shownActions[0].id}`
            : null;

  /** The key of the option React Aria highlights (aria-activedescendant). */
  function activeKey(): string | null {
    const id = inputRef.current?.getAttribute("aria-activedescendant");
    const el = id ? document.getElementById(id) : null;
    return el?.querySelector<HTMLElement>("[data-palette-key]")?.dataset.paletteKey ?? null;
  }

  const sectionClass = "py-1";
  const headerClass = "px-4 pt-2 pb-1 text-sm font-semibold text-ink-muted";
  const itemClass = ({ isFocused }: { isFocused: boolean }) =>
    cn(
      "mx-1 flex items-center gap-3 rounded-control px-3 py-2 cursor-default outline-none select-none text-base",
      isFocused && "bg-accent-soft"
    );
  const itemRow = (prefix: string, a: PaletteItem) => (
    <ListBoxItem key={a.id} id={`${prefix}:${a.id}`} textValue={a.label} className={itemClass}>
      <span hidden data-palette-key={`${prefix}:${a.id}`} />
      <span aria-hidden className="text-ink-muted shrink-0">
        {a.icon}
      </span>
      <span className="flex-1 min-w-0 truncate">{a.label}</span>
      {a.trailing && <span className="shrink-0">{a.trailing}</span>}
    </ListBoxItem>
  );

  /** In a sub-view, Escape goes back to the search instead of closing. */
  function escapeBack(e: React.KeyboardEvent) {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    back();
  }

  if (mode.kind === "newCard") {
    return (
      <div onKeyDownCapture={escapeBack}>
        <NewCardForm
          locale={locale}
          board={mode.board}
          column={mode.column}
          busy={busy}
          onBack={back}
          onSubmit={async (title) => {
            if (busy) return;
            setBusy(true);
            const result = ui.report(await addCardAction(fd({ columnId: mode.column.id, title })));
            setBusy(false);
            if (!result.ok) return;
            const [id] = result.data.ids;
            markLocalCards(result.data.ids);
            go(`/tasks/${mode.board.id}/cards/${id}`);
          }}
        />
      </div>
    );
  }

  if (mode.kind === "deadline") {
    const card = mode.card;
    const current = card.deadline ? deadlineKey(card.deadline) : null;
    return (
      <div
        onKeyDownCapture={escapeBack}
        onKeyDown={(e) => {
          // Backspace goes back here too (there is no text to delete, except in the date field).
          if (e.key === "Backspace" && !(e.target instanceof HTMLInputElement)) {
            e.preventDefault();
            back();
          }
        }}
      >
        <ScopeBar locale={locale} title={card.title} backLabel={backLabel(mode.from)} onBack={back} />
        <div className="p-3" aria-busy={busy || undefined}>
          <DatePickerPanel
            title={tr("datePickerTitle", { title: card.title })}
            value={current}
            locale={locale}
            onPick={(next) => {
              if (next === current) {
                back();
                return;
              }
              void change(
                () => updateCardAction(fd({ cardId: card.id, deadline: deadlineField(next) })),
                next
                  ? tr("paletteCardDeadlineSet", { title: card.title, date: deadlineLabel(next, intlLocale(locale)) })
                  : tr("paletteCardDeadlineCleared", { title: card.title })
              );
            }}
          />
        </div>
      </div>
    );
  }

  const scoped = mode.kind !== "search";
  const scopeTitle = mode.kind === "loading" ? mode.title : mode.kind === "search" ? "" : mode.card.title;
  const inputLabel =
    mode.kind === "tags"
      ? tr("paletteTagsLabel", { title: scopeTitle })
      : mode.kind === "people"
        ? tr("palettePeopleLabel", { title: scopeTitle })
        : scoped
          ? tr("paletteCardActionsLabel", { title: scopeTitle })
          : t("paletteSearchLabel", locale);
  const placeholder =
    mode.kind === "tags"
      ? t("paletteTagsPlaceholder", locale)
      : mode.kind === "people"
        ? t("palettePeoplePlaceholder", locale)
        : scoped
          ? t("paletteCardActionsPlaceholder", locale)
          : t("paletteSearchLabel", locale);

  return (
    // The tag and people lists get their own instance: the highlight
    // (aria-activedescendant) must not point at an option of the card's
    // actions they were opened from.
    <div
      key={mode.kind === "tags" || mode.kind === "people" ? mode.kind : "main"}
      onKeyDownCapture={scoped ? escapeBack : undefined}
    >
      <Autocomplete inputValue={query} onInputChange={setQuery}>
        {scoped && (
          <ScopeBar
            locale={locale}
            title={mode.kind === "tags" || mode.kind === "people" ? inputLabel : scopeTitle}
            backLabel={backLabel(isCardView(mode) ? mode.from : "search")}
            onBack={back}
          />
        )}
        <TextField aria-label={inputLabel} autoFocus className="flex items-center gap-2 border-b border-line px-4 focus-within:shadow-[inset_0_-2px_0_rgb(var(--accent))]">
          <Search size={18} aria-hidden className="text-ink-muted shrink-0" />
          <Input
            ref={inputRef}
            placeholder={placeholder}
            className="flex-1 min-w-0 h-12 text-md text-ink placeholder:text-ink-muted !bg-transparent !border-0 !shadow-none !rounded-none !p-0 !outline-none"
            onKeyDown={(e) => {
              const input = e.currentTarget;
              if (scoped && e.key === "Backspace" && input.value === "") {
                e.preventDefault();
                back();
                return;
              }
              if (searching && e.key === "ArrowRight" && input.selectionStart === input.value.length) {
                // Card actions for the highlighted card result.
                const key = activeKey();
                if (key?.startsWith("card:")) {
                  const card = cards.find((c) => `card:${c.id}` === key);
                  if (card) {
                    e.preventDefault();
                    void openCardMode(card.id, card.title);
                  }
                }
                return;
              }
              // Enter with nothing highlighted (after pasting or deleting text,
              // or when the highlight points at an option of a list that was
              // just replaced) opens the top result.
              if (e.key === "Enter" && firstKey && !activeKey()) {
                e.preventDefault();
                runKey(firstKey);
              }
            }}
          />
          <Kbd className="shrink-0 hidden sm:inline-flex">Esc</Kbd>
        </TextField>
        {/* The scroll container is focusable so the list can be scrolled from
            the keyboard too (the options only get virtual focus). */}
        <div className="max-h-[min(60vh,28rem)] overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent" tabIndex={0}>
          <ListBox
            aria-label={scoped ? inputLabel : t("paletteLabel", locale)}
            onAction={(key) => runKey(String(key))}
            className="py-1 outline-none"
            renderEmptyState={() => (
              <p className="px-4 py-6 text-base text-ink-muted" role={pending || mode.kind === "loading" ? "status" : undefined}>
                {pending || mode.kind === "loading"
                  ? t("paletteSearching", locale)
                  : t("paletteNoResults", locale).replace("{query}", trimmed)}
              </p>
            )}
          >
            {boards.length > 0 && (
              <ListBoxSection id="boards" className={sectionClass}>
                <Header className={headerClass}>{t("paletteGroupBoards", locale)}</Header>
                {boards.map((b) => (
                  <ListBoxItem key={b.id} id={`board:${b.id}`} textValue={b.name} className={itemClass}>
                    <span hidden data-palette-key={`board:${b.id}`} />
                    <span aria-hidden className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: b.color }} />
                    <span className="flex-1 min-w-0 truncate">{b.name}</span>
                    <ArrowRight size={16} aria-hidden className="text-ink-muted shrink-0" />
                  </ListBoxItem>
                ))}
              </ListBoxSection>
            )}
            {cards.length > 0 && (
              <ListBoxSection id="cards" className={sectionClass}>
                <Header className={headerClass}>{t("paletteGroupCards", locale)}</Header>
                {cards.map((c) => (
                  <ListBoxItem key={c.id} id={`card:${c.id}`} textValue={c.title} className={itemClass}>
                    <span hidden data-palette-key={`card:${c.id}`} />
                    <FileText size={16} aria-hidden className="text-ink-muted shrink-0 self-start mt-0.5" />
                    <span className="flex-1 min-w-0">
                      <span className="block truncate font-medium">{c.title}</span>
                      <span className="block truncate text-sm text-ink-muted">
                        {t("paletteCardLocation", locale).replace("{column}", c.columnName).replace("{board}", c.boardName)}
                        {c.archived && (
                          <>
                            <span aria-hidden> · </span>
                            <span className="inline-flex items-center gap-1 align-bottom">
                              <Archive size={14} aria-hidden />
                              {t("cardArchivedBadge", locale)}
                            </span>
                          </>
                        )}
                      </span>
                      {c.snippet && <Snippet text={c.snippet} />}
                    </span>
                  </ListBoxItem>
                ))}
              </ListBoxSection>
            )}
            {shownContext.length > 0 && contextCard && (
              <ListBoxSection id="context" className={sectionClass}>
                <Header className={headerClass}>{tr("paletteGroupThisCard", { title: contextCard.title })}</Header>
                {shownContext.map((a) => itemRow("context", a))}
              </ListBoxSection>
            )}
            {shownCardItems.length > 0 && (
              <ListBoxSection id="card-actions" className={sectionClass}>
                {shownCardItems.map((a) => itemRow("cardAction", a))}
              </ListBoxSection>
            )}
            {shownActions.length > 0 && (
              <ListBoxSection id="actions" className={sectionClass}>
                <Header className={headerClass}>{t("paletteGroupActions", locale)}</Header>
                {shownActions.map((a) => itemRow("action", a))}
              </ListBoxSection>
            )}
          </ListBox>
        </div>
        {searching && !hasTerms && <p className="px-4 py-3 border-t border-line text-sm text-ink-muted">{t("paletteHint", locale)}</p>}
        {searching && cards.length > 0 && (
          <p className="hidden sm:flex items-center gap-1.5 px-4 py-2 border-t border-line text-sm text-ink-muted">
            <Kbd>
              <span aria-hidden>→</span>
              <span className="sr-only">{t("paletteKeyRight", locale)}</span>
            </Kbd>
            {t("paletteCardActionsHint", locale)}
          </p>
        )}
      </Autocomplete>
    </div>
  );
}

/** Position past the end: the server puts the card last in the column. */
const END_OF_COLUMN = 1_000_000;

function isCardView(mode: Mode): mode is Extract<Mode, { kind: CardView }> {
  return mode.kind === "deadline" || mode.kind === "tags" || mode.kind === "people";
}

/** The back button's text: a sub-view opened from a card's actions returns there. */
function backLabel(from: "search" | "card"): DictKey {
  return from === "card" ? "paletteBackToActions" : "paletteBack";
}

function ScopeBar({
  locale,
  title,
  backLabel = "paletteBack",
  onBack,
}: {
  locale: Locale;
  title: string;
  backLabel?: DictKey;
  onBack: () => void;
}) {
  return (
    <div className="flex items-center gap-2 border-b border-line px-2 py-1.5 text-sm text-ink-muted">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1 rounded-control px-2 min-h-8 hover:text-ink hover:bg-ink/5"
      >
        <ArrowLeft size={14} aria-hidden />
        {t(backLabel, locale)}
      </button>
      <span aria-hidden>/</span>
      <span className="truncate font-medium text-ink">{title}</span>
    </div>
  );
}

function NewCardForm({
  locale,
  board,
  column,
  busy,
  onBack,
  onSubmit,
}: {
  locale: Locale;
  board: PaletteBoard;
  column: PaletteColumn;
  busy: boolean;
  onBack: () => void;
  onSubmit: (title: string) => void;
}) {
  const [title, setTitle] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const value = title.trim();
        if (value) onSubmit(value);
      }}
    >
      <ScopeBar locale={locale} title={t("paletteNewCard", locale).replace("{board}", board.name)} onBack={onBack} />
      <label className="flex items-center gap-2 border-b border-line px-4 focus-within:shadow-[inset_0_-2px_0_rgb(var(--accent))]">
        <Plus size={18} aria-hidden className="text-ink-muted shrink-0" />
        <span className="sr-only">{t("paletteNewCardTitle", locale)}</span>
        <input
          autoFocus
          required
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Backspace" && title === "") {
              e.preventDefault();
              onBack();
            }
          }}
          placeholder={t("paletteNewCardTitle", locale)}
          aria-describedby="palette-new-card-hint"
          className="flex-1 min-w-0 h-12 text-md text-ink placeholder:text-ink-muted !bg-transparent !border-0 !shadow-none !rounded-none !p-0 !outline-none"
        />
        <Kbd className="shrink-0 hidden sm:inline-flex">Enter</Kbd>
      </label>
      <p id="palette-new-card-hint" className="px-4 py-3 text-sm text-ink-muted" aria-live="polite">
        {busy ? t("paletteAdding", locale) : t("paletteNewCardHint", locale).replace("{column}", column.name)}
      </p>
    </form>
  );
}

/** Renders FTS5 snippet markers as highlighted text, never as HTML. */
function Snippet({ text }: { text: string }) {
  const parts = parseSnippet(squashWhitespace(text));
  return (
    <span className="block truncate text-sm text-ink-muted">
      {parts.map((part, i) =>
        part.match ? (
          <mark key={i} className="bg-transparent font-semibold text-ink">
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        )
      )}
    </span>
  );
}
