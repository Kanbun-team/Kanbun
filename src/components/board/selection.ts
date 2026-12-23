"use client";

import { createContext, useContext, useSyncExternalStore } from "react";

// The selected cards of a board (docs/BULK_EDIT.md). A small store rather
// than React state: selecting one card re-renders that card and the bar,
// not every memoized column and card of the board.

export class CardSelection {
  private ids = new Set<string>();
  private version = 0;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Changes with every change of the selection. */
  getVersion = () => this.version;

  get size() {
    return this.ids.size;
  }

  has(id: string) {
    return this.ids.has(id);
  }

  list() {
    return [...this.ids];
  }

  toggle(id: string) {
    if (this.ids.has(id)) this.ids.delete(id);
    else this.ids.add(id);
    this.emit();
  }

  add(ids: string[]) {
    const before = this.ids.size;
    for (const id of ids) this.ids.add(id);
    if (this.ids.size !== before) this.emit();
  }

  /** Selects (`on`) or deselects all of `ids`, e.g. a range in the list view. */
  set(ids: string[], on: boolean) {
    let changed = false;
    for (const id of ids) {
      if (on !== this.ids.has(id)) {
        if (on) this.ids.add(id);
        else this.ids.delete(id);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  /** Keeps only the cards still there (and shown). */
  retain(keep: (id: string) => boolean) {
    let changed = false;
    for (const id of this.ids) {
      if (!keep(id)) {
        this.ids.delete(id);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  clear() {
    if (this.ids.size === 0) return;
    this.ids.clear();
    this.emit();
  }

  private emit() {
    this.version++;
    for (const listener of this.listeners) listener();
  }
}

export const SelectionContext = createContext<CardSelection | null>(null);

const noSubscribe = () => () => {};

/** Whether this card is selected. False without a selection (observers). */
export function useCardSelected(cardId: string): boolean {
  const selection = useContext(SelectionContext);
  return useSyncExternalStore(
    selection?.subscribe ?? noSubscribe,
    () => selection?.has(cardId) ?? false,
    () => false
  );
}

/** How many cards are selected: while any are, a click selects instead of opening. */
export function useSelectionSize(selection: CardSelection | null): number {
  return useSyncExternalStore(
    selection?.subscribe ?? noSubscribe,
    () => selection?.size ?? 0,
    () => 0
  );
}

export function useSelection(): CardSelection | null {
  return useContext(SelectionContext);
}

/** Re-renders on every change of the selection (the list view's checkboxes). */
export function useSelectionVersion(selection: CardSelection | null): number {
  return useSyncExternalStore(
    selection?.subscribe ?? noSubscribe,
    () => selection?.getVersion() ?? 0,
    () => 0
  );
}
