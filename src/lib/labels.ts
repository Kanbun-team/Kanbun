import { t, type Locale } from "@/lib/i18n";

export const PRIORITIES = ["low", "normal", "high", "critical"] as const;
export type Priority = (typeof PRIORITIES)[number];

export function priorityLabel(p: string, locale: Locale): string {
  switch (p) {
    case "low":
      return t("priorityLow", locale);
    case "high":
      return t("priorityHigh", locale);
    case "critical":
      return t("priorityCritical", locale);
    case "normal":
    default:
      return t("priorityNormal", locale);
  }
}

export function priorityClass(p: string): string {
  switch (p) {
    case "low":
      return "bg-ink-muted";
    case "high":
      return "bg-warning";
    case "critical":
      return "bg-danger";
    case "normal":
    default:
      return "bg-accent";
  }
}

/**
 * Classes for the priority pill on a card face, or null when the priority
 * carries no signal (Low and Normal show nothing, DESIGN.md 4.1).
 */
export function priorityBadgeClass(p: string): string | null {
  switch (p) {
    case "high":
      return "bg-warning/10 text-warning";
    case "critical":
      return "bg-danger/10 text-danger";
    default:
      return null;
  }
}

export const ROLES = ["member", "admin", "guest"] as const;
export type Role = (typeof ROLES)[number];

export function asAppRole(role: string): Role {
  return role === "admin" ? "admin" : role === "guest" ? "guest" : "member";
}

export function roleFullLabel(role: string, locale: Locale): string {
  const r = asAppRole(role);
  return r === "admin" ? t("roleAdmin", locale) : r === "guest" ? t("roleGuest", locale) : t("roleMember", locale);
}

export function roleBadgeClass(role: string): string {
  const r = asAppRole(role);
  return r === "admin"
    ? "bg-accent-soft text-accent"
    : r === "guest"
      ? "bg-warning/10 text-warning"
      : "bg-ink/5 text-ink-muted";
}

export function boardRoleLabel(role: string, locale: Locale): string {
  return role === "owner"
    ? t("boardOwner", locale)
    : role === "observer"
      ? t("boardObserver", locale)
      : t("boardMember", locale);
}

export function statusLabel(done: boolean, locale: Locale): string {
  return done ? t("yes", locale) : t("no", locale);
}

const FIELD_TYPE_KEYS = {
  text: "customFieldTypeText",
  number: "customFieldTypeNumber",
  date: "customFieldTypeDate",
  dropdown: "customFieldTypeDropdown",
  checkbox: "customFieldTypeCheckbox",
  link: "customFieldTypeLink",
  person: "customFieldTypePerson",
} as const;

/** The name of a custom field type (src/lib/custom-fields.ts). */
export function fieldTypeLabel(type: keyof typeof FIELD_TYPE_KEYS, locale: Locale): string {
  return t(FIELD_TYPE_KEYS[type], locale);
}
