import { matchesTerms } from "@/lib/search-query";

// Pure helpers behind the command palette's card actions
// (src/components/CommandPalette.tsx), kept here so they can be unit-tested.

/** Absolute link to a card, as the address bar shows it when the card is open. */
export function cardUrl(origin: string, boardId: string, cardId: string): string {
  return `${origin.replace(/\/+$/, "")}/tasks/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}`;
}

/**
 * The `deadline` field for updateCardAction from a date picker value: a
 * calendar date ("YYYY-MM-DD") becomes UTC midnight, which is how deadlines
 * are stored; null clears it (the action reads "" as "no deadline").
 */
export function deadlineField(key: string | null): string {
  return key ? `${key}T00:00:00.000Z` : "";
}

/** Whether a palette option matches the typed words, by its label or extra keywords (a username). */
export function matchesOption(label: string, keywords: string | undefined, terms: string[]): boolean {
  return matchesTerms(keywords ? `${label} ${keywords}` : label, terms);
}

/**
 * Options of a toggle list (tags, assignees): the ones already on the card
 * first, so removing one is a short trip, each group in its original order.
 */
export function onFirst<T extends { on: boolean }>(options: readonly T[]): T[] {
  return [...options.filter((o) => o.on), ...options.filter((o) => !o.on)];
}

/** The name a person is shown by. */
export function personName(p: { displayName: string | null; username: string }): string {
  return p.displayName?.trim() || p.username;
}

/** A calendar date ("YYYY-MM-DD", a stored deadline) for a toast, in the reader's language. */
export function deadlineLabel(key: string, intlTag: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Intl.DateTimeFormat(intlTag, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, d))
  );
}
