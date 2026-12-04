// The board filter state. Shared by the filter popover (client) and saved
// filters (stored as JSON, validated by board-filters-schema.ts on the server).
export interface Filters {
  query: string;
  assigneeId: string;
  tagId: string;
  priority: string;
  deadline: "" | "overdue" | "has" | "none";
  mine: boolean;
  /**
   * A custom field to filter by and the value to match (see
   * matchesFieldFilter in src/lib/custom-fields.ts). Both empty: no filter.
   */
  fieldId: string;
  fieldValue: string;
}

export const EMPTY_FILTERS: Filters = {
  query: "",
  assigneeId: "",
  tagId: "",
  priority: "",
  deadline: "",
  mine: false,
  fieldId: "",
  fieldValue: "",
};

/** A custom field filter is on once both the field and a value are picked. */
export function isFieldFiltering(f: Filters): boolean {
  return !!f.fieldId && !!f.fieldValue;
}

export function isFiltering(f: Filters): boolean {
  return f.query.trim() !== "" || !!f.assigneeId || !!f.tagId || !!f.priority || !!f.deadline || f.mine || isFieldFiltering(f);
}

export function sameFilters(a: Filters, b: Filters): boolean {
  return (
    a.query.trim() === b.query.trim() &&
    a.assigneeId === b.assigneeId &&
    a.tagId === b.tagId &&
    a.priority === b.priority &&
    a.deadline === b.deadline &&
    a.mine === b.mine &&
    (isFieldFiltering(a) ? a.fieldId === b.fieldId && a.fieldValue === b.fieldValue : !isFieldFiltering(b))
  );
}
