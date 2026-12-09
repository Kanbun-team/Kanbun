export interface MemberOption {
  id: string;
  displayName: string | null;
  username: string;
  avatarUrl: string | null;
}

export interface TagOption {
  id: string;
  name: string;
  color: string;
}

export interface TemplateOption {
  id: string;
  name: string;
}

export interface CardDTO {
  id: string;
  title: string;
  priority: string;
  coverColor: string | null;
  deadline: string | null;
  position: number;
  assignees: MemberOption[];
  tags: TagOption[];
  subtasksTotal: number;
  subtasksDone: number;
  commentsCount: number;
  blockedByCount: number;
  attachmentsCount: number;
  /**
   * Custom field values by field id, stored form (src/lib/custom-fields.ts).
   * Absent when the card has none.
   */
  fields?: Record<string, string>;
  /**
   * Time spent (finished entries) and the estimate, in minutes
   * (docs/TIME_TRACKING.md). Absent when the card has neither.
   */
  time?: import("@/lib/time-tracking").CardTime;
  /**
   * Whole days in the current column, only when that is longer than usual
   * for the column (board insights, src/lib/flow.ts). Absent otherwise.
   */
  staleDays?: number;
}

export interface ColumnDTO {
  id: string;
  name: string;
  position: number;
  wipLimit: number | null;
  cards: CardDTO[];
}

export type CardPatch = Partial<Pick<CardDTO, "title" | "priority" | "coverColor" | "deadline" | "assignees" | "tags">>;

export interface SavedFilterDTO {
  id: string;
  name: string;
  filters: import("@/lib/board-filters").Filters;
  /** The creator and board managers can delete it. */
  canDelete: boolean;
}

export const columnKey = (id: string) => `col:${id}`;
export const isColumnKey = (id: string) => id.startsWith("col:");
export const columnIdOf = (key: string) => key.slice(4);
